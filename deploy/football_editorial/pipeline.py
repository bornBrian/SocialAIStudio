"""CLI orchestration for the FootbaPlays editorial engine."""

import argparse
import json
import os
import sys
from pathlib import Path

from . import claims as claims_mod
from . import discovery as discovery_mod
from . import narrative as narrative_mod
from . import research as research_mod
from .common import BACKLOG_PATH, EDITORIAL_DIR, write_json, now_iso
from .llm import LLMError, make_provider


def _log(msg):
    print("[editorial] " + msg, flush=True)


def cmd_discover(args):
    result = discovery_mod.discover(
        include_google=not args.no_google,
        include_direct=not args.no_direct,
        path=args.backlog,
        log=_log if not args.quiet else None,
    )
    print("\nBacklog: %s (%d stories)" % (args.backlog or BACKLOG_PATH, result["backlog"]["story_count"]))
    print("Category counts: %s" % json.dumps(result["backlog"]["category_counts"], ensure_ascii=False))
    print("Status counts: %s" % json.dumps(result["backlog"]["status_counts"], ensure_ascii=False))
    shown = 0
    for s in result["backlog"]["stories"]:
        if args.category and s["category"] != args.category:
            continue
        scores = s["scores"]
        print("\n- [%s] %s" % (s["editorial_status"], s["title"][:95]))
        print("  id=%s category=%s overall=%.2f potential=%.2f evidence=%.2f fresh=%.2f sources=%d publishers=%d" % (
            s["story_id"], s["category"], scores["overall"], scores["documentary_potential"],
            scores["evidence_quality"], scores["freshness"], s["source_count"], s["independent_publishers"],
        ))
        print("  flags=%s" % (", ".join(s["flags"]) or "none"))
        print("  question=%s" % s["central_question"])
        shown += 1
        if shown >= args.show:
            break
    if args.json:
        write_json(args.json, result["backlog"])


def _resolve_story(args):
    story = None
    # If a research package already exists for this slug, reuse it instead of
    # fuzzy-matching a different backlog story (cmd_research handles the fallback).
    if getattr(args, "slug", None):
        from .common import EDITORIAL_DIR
        if (EDITORIAL_DIR / "stories" / args.slug / "research.json").exists():
            return None
    if getattr(args, "story_id", None) or getattr(args, "slug", None):
        story = research_mod._story_lookup(
            story_id=getattr(args, "story_id", None), slug=getattr(args, "slug", None)
        )
        if story is None and not getattr(args, "topic", None) and not getattr(args, "slug", None):
            raise SystemExit("Story not found in backlog: %s" % (args.story_id or args.slug))
    if story is None and getattr(args, "category", None):
        # Pick highest-scoring auto-discovered story in that category.
        backlog = discovery_mod.load_backlog()
        cands = [s for s in backlog.get("stories", []) if s["category"] == args.category]
        if cands:
            story = cands[0]
    return story


def cmd_research(args):
    story = _resolve_story(args)
    if story is None and getattr(args, "slug", None):
        existing = research_mod.load_research(args.slug)
        story = {
            "story_id": existing.get("story_id") or existing.get("discovery_source"),
            "slug": existing.get("slug") or args.slug,
            "title": existing.get("topic") or args.slug,
            "category": existing.get("category"),
            "central_question": existing.get("central_question"),
            "publishers": [],
            "source_refs": [],
        }
        wiki_title = None
        for wp in existing.get("wikipedia_pages", []) or []:
            if not wiki_title:
                wiki_title = wp.get("title")
        args.wiki_title = getattr(args, "wiki_title", None) or wiki_title
        args.central_question = getattr(args, "central_question", None) or existing.get("central_question")
        args.output_slug = getattr(args, "output_slug", None) or args.slug
        args.topic = getattr(args, "topic", None) or existing.get("topic")
    research, paths = research_mod.build_research(
        story=story, topic=getattr(args, "topic", None),
        wiki_title=getattr(args, "wiki_title", None),
        log=_log if not args.quiet else None,
        max_full_articles=getattr(args, "max_articles", 6),
        central_question=getattr(args, "central_question", None),
        output_slug=getattr(args, "output_slug", None),
    )
    q = research["research_quality"]
    print("\nResearch saved: %s" % paths["research"])
    print("Sources: %d total, %d full text, %d independent full-text publishers, %d official full text" % (
        q["source_count"], q["full_text_source_count"], q["full_text_publishers"], q["official_full_text_count"],
    ))
    print("Gaps:")
    for g in research["gaps"]:
        print("  - " + g)


def cmd_claims(args):
    research = research_mod.load_working_research(args.slug)
    register = claims_mod.build_claims(research, log=_log if not args.quiet else None)
    print("\nClaims saved: %s" % (EDITORIAL_DIR / "stories" / args.slug / "claims.json"))
    print("Total claims: %d" % register["total_claims"])
    for k, v in sorted(register["status_counts"].items()):
        print("  %-26s %d" % (k, v))
    print("Independent corroboration: %d claims" % register["claims_with_independent_corroboration"])
    print("With contradictory/differing evidence: %d claims" % register["claims_with_contradictory_evidence"])


def _claims_match_research(claims_register, research):
    """Return True only if a complete claim register belongs to this research."""
    return claims_mod.claim_register_matches_research(claims_register, research)


def _load_or_rebuild_claims_register(slug, research, quiet=False):
    """Load the working claims cache only when it is complete and current.

    Never falls back to the keyword-only persisted register. A missing, stale
    or invalid working cache is rebuilt from the current research package. If
    the rebuilt register still fails preconditions, generation stops explicitly.
    """
    log = None if quiet else _log
    candidate = None
    try:
        candidate = claims_mod.load_working_claims(slug)
    except FileNotFoundError:
        candidate = None
    if candidate is not None and _claims_match_research(candidate, research):
        return candidate
    if log:
        log("working claims cache is missing, stale or invalid; rebuilding claims from current research")
    register = claims_mod.build_claims(research, log=log)
    problems = claims_mod.claim_register_validation_problems(research, register)
    if problems:
        reasons = sorted({str(p.get("reason")) for p in problems})
        kind = "insufficient_evidence" if set(reasons) <= {
            "missing_source_text", "claim_not_in_source_text"
        } else "invalid_claim_register"
        details = ", ".join(
            "%s:%s" % (p.get("claim_id") or "-", p.get("reason")) for p in problems[:8]
        )
        raise narrative_mod.NarrativeGenerationError(
            "Rebuilt claim register failed evidence preconditions (%s)." % details,
            errors=["%s:%s" % (p.get("claim_id") or "-", p.get("reason")) for p in problems],
            attempts=0, provider={}, kind=kind,
        )
    return register


def cmd_narrative(args):
    output_dir = (
        getattr(args, "output_dir", None)
        or os.environ.get("FOOTBALL_EDITORIAL_OUTPUT_DIR")
        or None
    )
    research = research_mod.load_working_research(args.slug)
    try:
        register = _load_or_rebuild_claims_register(
            args.slug, research, quiet=not not args.quiet)
    except narrative_mod.NarrativeGenerationError as e:
        print("\nGENERATION STOPPED (%s): %s" % (e.kind, e.message), file=sys.stderr)
        print("No narrative file was written. Template fallback is disabled.", file=sys.stderr)
        return 2
    provider = make_provider(
        args.provider, model=args.model or None, endpoint=args.endpoint or None,
    )
    print("LLM provider: %s | endpoint host: %s | model: %s | token source: %s" % (
        provider.provider_name, provider.host, provider.model, provider.token_source,
    ))
    try:
        narrative = narrative_mod.generate_narrative(
            research, register, provider=provider, max_model_attempts=args.max_attempts,
            log=_log if not args.quiet else None,
            reasoning_effort=getattr(args, "reasoning_effort", None),
            max_completion_tokens=getattr(args, "max_completion_tokens", 4096),
            output_dir=output_dir,
        )
    except LLMError as e:
        print("\nGENERATION STOPPED (LLM error: %s): %s" % (e.kind, e.message), file=sys.stderr)
        return 2
    except narrative_mod.NarrativeGenerationError as e:
        print("\nGENERATION STOPPED (%s): %s" % (e.kind, e.message), file=sys.stderr)
        for err in e.errors:
            print("  - " + err, file=sys.stderr)
        print("No narrative file was written. Template fallback is disabled.", file=sys.stderr)
        return 2
    out_dir = Path(output_dir) if output_dir else (EDITORIAL_DIR / "stories" / args.slug)
    print("\nNarrative saved: %s" % (out_dir / "narrative.json"))
    print("Title: %s" % narrative["title"])
    print("Structure: %s" % narrative["structure_name"])
    print("Words: %d | estimated spoken: %.2f min" % (
        narrative["narration_word_count"], narrative["estimated_duration_minutes"]))
    print("Quality: %s | fact paragraphs=%d background=%d analysis=%d | claims cited=%d" % (
        narrative["quality"]["verdict"], narrative["quality"]["stats"]["fact_paragraphs"],
        narrative["quality"]["stats"]["background_paragraphs"],
        narrative["quality"]["stats"]["analysis_paragraphs"],
        narrative["quality"]["stats"]["claims_cited"],
    ))
    return 0


def cmd_run(args):
    story = _resolve_story(args)
    research, paths = research_mod.build_research(
        story=story, topic=getattr(args, "topic", None),
        wiki_title=getattr(args, "wiki_title", None),
        log=_log if not args.quiet else None,
        max_full_articles=getattr(args, "max_articles", 6),
        central_question=getattr(args, "central_question", None),
        output_slug=getattr(args, "output_slug", None),
    )
    _log("research: %d sources, %d full text" % (
        research["research_quality"]["source_count"], research["research_quality"]["full_text_source_count"]))
    register = claims_mod.build_claims(research, log=_log if not args.quiet else None)
    provider = make_provider(args.provider, model=args.model or None, endpoint=args.endpoint or None)
    print("LLM provider: %s | endpoint host: %s | model: %s | token source: %s" % (
        provider.provider_name, provider.host, provider.model, provider.token_source,
    ))
    try:
        narrative = narrative_mod.generate_narrative(
            research, register, provider=provider, max_model_attempts=args.max_attempts,
            log=_log if not args.quiet else None,
            reasoning_effort=getattr(args, "reasoning_effort", None),
            max_completion_tokens=getattr(args, "max_completion_tokens", 4096),
        )
    except LLMError as e:
        print("\nGENERATION STOPPED (LLM error: %s): %s" % (e.kind, e.message), file=sys.stderr)
        return 2
    except narrative_mod.NarrativeGenerationError as e:
        print("\nGENERATION STOPPED (%s): %s" % (e.kind, e.message), file=sys.stderr)
        for err in e.errors:
            print("  - " + err, file=sys.stderr)
        return 2
    print("\nNarrative: %s" % (EDITORIAL_DIR / "stories" / research["slug"] / "narrative.json"))
    print("Title: %s" % narrative["title"])
    print("Words: %d | ~%.2f min | quality: %s" % (
        narrative["narration_word_count"], narrative["estimated_duration_minutes"],
        narrative["quality"]["verdict"]))
    return 0


def cmd_smoke(args):
    provider = make_provider(args.provider, model=args.model or None, endpoint=args.endpoint or None)
    info = {
        "test_type": "local_or_runner_api_call",
        "started_at": now_iso(),
        **provider.describe(),
    }
    print("LLM smoke test: provider=%s host=%s model=%s token_source=%s" % (
        provider.provider_name, provider.host, provider.model, provider.token_source))
    try:
        res = provider.generate(
            [
                {"role": "system", "content": "You are a football analyst. Reply with one concise paragraph only."},
                {"role": "user", "content": "In one short paragraph, explain why a high defensive line can be vulnerable to a fast counter-attack."},
            ],
            max_completion_tokens=1024,
            temperature=0.2,
            reasoning_effort="low",
            reasoning_format="hidden",
        )
        content = res.get("content") or ""
        ok = bool(content.strip())
        info.update({
            "status": "pass" if ok else "fail",
            "http_status": res.get("transport_status"),
            "model_returned": res.get("model"),
            "request_id": res.get("request_id"),
            "usage": res.get("usage"),
            "transport_attempts": res.get("attempts"),
            "response_ok": ok,
            "finish_reason": res.get("finish_reason"),
            "rate_limit": res.get("rate_limit"),
            "empty_content": not ok,
        })
        print("Result: %s | model_returned=%s | request_id=%s | usage=%s | finish_reason=%s" % (
            info["status"], info["model_returned"], info["request_id"], info["usage"], info["finish_reason"]))
        code = 0 if ok else 1
    except LLMError as e:
        info.update({
            "status": "fail",
            "error_kind": e.kind,
            "error": e.message,
            "attempts": getattr(e, "attempts", None),
            "http_status": getattr(e, "transport_status", None),
            "model_returned": getattr(e, "model_returned", None),
            "request_id": getattr(e, "request_id", None),
            "usage": getattr(e, "usage", None),
            "finish_reason": getattr(e, "finish_reason", None),
            "rate_limit": getattr(e, "rate_limit", None),
            "empty_content": True,
        })
        print("Result: fail | error_kind=%s | %s" % (e.kind, e.message), file=sys.stderr)
        code = 2
    except Exception as e:
        info.update({"status": "fail", "error_kind": type(e).__name__, "error": str(e)[:300]})
        print("Result: fail | %s: %s" % (type(e).__name__, str(e)[:200]), file=sys.stderr)
        code = 2
    info["finished_at"] = now_iso()
    if args.out:
        write_json(args.out, info)
        print("Smoke result saved: %s" % args.out)
    return code


def build_parser():
    parser = argparse.ArgumentParser(description="FootbaPlays editorial engine (Milestone 2)")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("discover", help="discover stories and update backlog")
    p.add_argument("--no-google", action="store_true")
    p.add_argument("--no-direct", action="store_true")
    p.add_argument("--category", default=None)
    p.add_argument("--show", type=int, default=10)
    p.add_argument("--json", default=None, help="also write backlog copy to this path")
    p.add_argument("--backlog", default=None)
    p.add_argument("--quiet", action="store_true")
    p.set_defaults(func=cmd_discover)

    p = sub.add_parser("research", help="build a research package")
    p.add_argument("slug", nargs="?", default=None)
    p.add_argument("--story-id", default=None)
    p.add_argument("--topic", default=None)
    p.add_argument("--wiki-title", default=None)
    p.add_argument("--central-question", default=None)
    p.add_argument("--output-slug", default=None)
    p.add_argument("--category", default=None)
    p.add_argument("--max-articles", type=int, default=6)
    p.add_argument("--quiet", action="store_true")
    p.set_defaults(func=cmd_research)

    p = sub.add_parser("claims", help="build the claims register for a research package")
    p.add_argument("slug")
    p.add_argument("--quiet", action="store_true")
    p.set_defaults(func=cmd_claims)

    p = sub.add_parser("narrative", help="generate and validate the narrative for a story")
    p.add_argument("slug")
    p.add_argument("--provider", default=None)
    p.add_argument("--model", default=None)
    p.add_argument("--endpoint", default=None)
    p.add_argument("--max-attempts", type=int, default=2)
    p.add_argument("--reasoning-effort", default=None)
    p.add_argument("--max-completion-tokens", type=int, default=4096)
    p.add_argument("--output-dir", default=None, help="isolated directory for generated artifacts")
    p.add_argument("--quiet", action="store_true")
    p.set_defaults(func=cmd_narrative)

    p = sub.add_parser("run", help="research + claims + narrative for one story")
    p.add_argument("slug", nargs="?", default=None)
    p.add_argument("--story-id", default=None)
    p.add_argument("--topic", default=None)
    p.add_argument("--wiki-title", default=None)
    p.add_argument("--central-question", default=None)
    p.add_argument("--output-slug", default=None)
    p.add_argument("--category", default=None)
    p.add_argument("--max-articles", type=int, default=6)
    p.add_argument("--provider", default=None)
    p.add_argument("--model", default=None)
    p.add_argument("--endpoint", default=None)
    p.add_argument("--max-attempts", type=int, default=2)
    p.add_argument("--reasoning-effort", default=None)
    p.add_argument("--max-completion-tokens", type=int, default=4096)
    p.add_argument("--quiet", action="store_true")
    p.set_defaults(func=cmd_run)

    p = sub.add_parser("smoke", help="test the LLM endpoint with one small JSON call")
    p.add_argument("--provider", default=None)
    p.add_argument("--model", default=None)
    p.add_argument("--endpoint", default=None)
    p.add_argument("--out", default=None)
    p.set_defaults(func=cmd_smoke)
    return parser


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args) or 0


if __name__ == "__main__":
    sys.exit(main())
