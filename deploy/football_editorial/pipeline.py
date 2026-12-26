"""CLI orchestration for the FootbaPlays editorial engine."""

import argparse
import json
import os
import sys
from pathlib import Path

from . import claims as claims_mod
from . import discovery as discovery_mod
from . import dossier as dossier_mod
from . import narrative as narrative_mod
from . import research as research_mod
from .common import BACKLOG_PATH, EDITORIAL_DIR, read_json, slugify, work_file, write_json, write_text, now_iso
from .llm import LLMError, make_provider


def _log(msg):
    print("[editorial] " + msg, flush=True)


def cmd_discover(args):
    result = discovery_mod.discover(
        include_google=not args.no_google,
        include_direct=not args.no_direct,
        include_youtube=not getattr(args, "no_youtube", False),
        path=args.backlog,
        log=_log if not args.quiet else None,
    )
    for gap in result.get("source_gaps") or []:
        print("Source gap: %s" % gap)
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
        extra_source_urls=getattr(args, "source_url", None),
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


def _select_dossier_story(backlog, new_ids=None, category=None, slug=None, story_id=None):
    stories = list(backlog.get("stories") or [])
    if story_id:
        for story in stories:
            if story.get("story_id") == story_id:
                return story
        return None
    if slug:
        for story in stories:
            if story.get("slug") == slug or story.get("story_id") == slug:
                return story
        # Story slugs are capped in length; accept a longer input slug when its
        # normalised form shares the stored prefix.
        normalized = slugify(slug)
        for story in stories:
            stored = str(story.get("slug") or "")
            if stored and (normalized.startswith(stored) or stored.startswith(normalized)):
                return story
        return None
    candidates = [
        s for s in stories
        if (not category or s.get("category") == category)
        and s.get("editorial_status") not in ("published", "rejected")
    ]
    new_set = set(new_ids or [])
    fresh = [s for s in candidates if s.get("story_id") in new_set and not (
        EDITORIAL_DIR / "stories" / str(s.get("slug")) / "research.json").exists()]
    if fresh:
        return fresh[0]
    unworked = [s for s in candidates if not (
        EDITORIAL_DIR / "stories" / str(s.get("slug")) / "research.json").exists()]
    if unworked:
        return unworked[0]
    if candidates:
        return candidates[0]
    return None


def _write_dossier_bundle(slug, research, register, output_dir=None, quiet=False):
    problems = claims_mod.claim_register_validation_problems(
        research, register, require_fingerprint=True)
    if problems:
        details = ", ".join("%s:%s" % (p.get("claim_id") or "-", p.get("reason")) for p in problems[:8])
        raise narrative_mod.NarrativeGenerationError(
            "Claim verification failed before dossier generation (%s)." % details,
            errors=["%s:%s" % (p.get("claim_id") or "-", p.get("reason")) for p in problems],
            attempts=0, provider={}, kind="invalid_claim_register",
        )
    dossier = dossier_mod.build_dossier(research, register)
    export = dossier_mod.build_editorial_export(dossier)
    out_dir = Path(output_dir) if output_dir else (EDITORIAL_DIR / "stories" / slug)
    out_dir.mkdir(parents=True, exist_ok=True)
    dossier_mod.write_dossier(out_dir, dossier)
    dossier_mod.write_editorial_export(out_dir, export)
    if not quiet:
        print("\nDossier saved: %s" % (out_dir / "dossier.json"))
        print("Editorial export saved: %s" % (out_dir / "editorial-package.json"))
        print("Story: %s" % (dossier.get("story_title") or slug))
        print("Sources: %d | claims: %d | chronology entries: %d | conflicts: %d" % (
            len(dossier.get("sources") or []), dossier.get("total_claims", 0),
            len(dossier.get("chronology") or []), len(dossier.get("contradictions") or [])))
        print("Status counts: %s" % json.dumps(dossier.get("status_counts") or {}, sort_keys=True))
        readiness = dossier.get("story_readiness") or {}
        print("Story readiness: %s — %s" % (readiness.get("status"), readiness.get("summary")))
        rq = dossier.get("research_quality") or {}
        print("Substantive sources: %s | independent substantive publishers: %s | primary sources: %s | corroborated/confirmed claims: %s" % (
            rq.get("substantive_full_text_sources"), rq.get("substantive_publishers"),
            rq.get("primary_source_count"), rq.get("independently_corroborated_essential_claims")))
        print("Output files: dossier.json, dossier.md, editorial-package.json, editorial-package.md")
    return dossier, export, out_dir


def _load_existing_for_dossier(slug, quiet=False):
    persisted = research_mod.load_research(slug)
    notes = []
    try:
        research = research_mod.load_working_research(slug)
        register = claims_mod.load_working_claims(slug)
        if claims_mod.claim_register_matches_research(register, research) and not claims_mod.claim_register_validation_problems(
                research, register, require_fingerprint=True):
            return research, register, notes
        notes.append("Working claims cache did not pass verification; dossier uses persisted claim metadata only.")
    except Exception:
        notes.append("Working full-text cache was unavailable; dossier uses persisted claim metadata only.")
    register = claims_mod.load_claims(slug)
    if not claims_mod.claim_register_matches_generation(register, persisted):
        raise narrative_mod.NarrativeGenerationError(
            "Persisted claims register does not match the persisted research package.",
            errors=["stale_claim_register"], attempts=0, provider={}, kind="invalid_claim_register")
    sources_by_id = {s.get("source_id"): s for s in persisted.get("sources") or []}
    provenance_bad = []
    for claim in register.get("claims") or []:
        ok, reason = claims_mod.validate_claim_provenance(claim, sources_by_id.get(claim.get("source_id")))
        if not ok:
            provenance_bad.append("%s:%s" % (claim.get("claim_id"), reason))
    if provenance_bad:
        raise narrative_mod.NarrativeGenerationError(
            "Persisted claims failed provenance validation (%s)." % ", ".join(provenance_bad[:8]),
            errors=provenance_bad, attempts=0, provider={}, kind="invalid_claim_register")
    notes.append("Claims were not rechecked against source text because the working cache was unavailable.")
    return persisted, register, notes


def cmd_dossier(args):
    """Discover, research, verify claims and build a dossier without any LLM provider."""
    output_dir = (
        getattr(args, "output_dir", None)
        or os.environ.get("FOOTBALL_EDITORIAL_OUTPUT_DIR")
        or None
    )
    log = _log if not getattr(args, "quiet", False) else None
    try:
        if getattr(args, "reuse_existing", False):
            slug = getattr(args, "slug", None)
            if not slug:
                raise SystemExit("dossier --reuse-existing requires a story slug")
            research, register, notes = _load_existing_for_dossier(slug, quiet=not not getattr(args, "quiet", False))
            for note in notes:
                print("Dossier note: %s" % note)
            if not getattr(args, "no_youtube", False):
                research = research_mod.enrich_research_with_youtube(research, log=log)
            dossier, export, out_dir = _write_dossier_bundle(
                slug, research, register, output_dir=output_dir, quiet=getattr(args, "quiet", False))
            if not getattr(args, "quiet", False):
                print("LLM provider: none (dossier mode does not construct a provider)")
            return 0

        backlog_path = getattr(args, "backlog", None)
        story = None
        new_ids = []
        if not getattr(args, "no_discover", False):
            result = discovery_mod.discover(
                include_google=not getattr(args, "no_google", False),
                include_direct=not getattr(args, "no_direct", False),
                include_youtube=not getattr(args, "no_youtube", False),
                path=backlog_path,
                log=log,
            )
            backlog = result["backlog"]
            new_ids = [r.get("story_id") for r in result.get("new_or_updated") or [] if r.get("story_id")]
            for gap in result.get("source_gaps") or []:
                if log:
                    log("discovery gap: %s" % gap)
            story = _select_dossier_story(
                backlog, new_ids=new_ids, category=getattr(args, "category", None),
                slug=getattr(args, "slug", None), story_id=getattr(args, "story_id", None))
            if story is None:
                raise SystemExit("No matching story found after discovery.")
            if log:
                log("selected story: %s (%s)" % (story.get("title"), story.get("story_id")))
        elif getattr(args, "story_id", None) or getattr(args, "slug", None):
            story = research_mod._story_lookup(
                story_id=getattr(args, "story_id", None), slug=getattr(args, "slug", None),
                backlog_path=backlog_path)
            if story is None:
                raise SystemExit("Story not found in backlog.")
        elif not getattr(args, "topic", None):
            raise SystemExit("Provide a slug, --story-id, --topic, or allow discovery to choose a story.")

        if story is None and not getattr(args, "topic", None):
            raise SystemExit("Story could not be selected.")
        research, paths = research_mod.build_research(
            story=story,
            topic=getattr(args, "topic", None),
            wiki_title=getattr(args, "wiki_title", None),
            log=log,
            max_full_articles=getattr(args, "max_articles", 6),
            central_question=getattr(args, "central_question", None),
            google=not getattr(args, "no_google", False),
            direct=not getattr(args, "no_direct", False),
            youtube=not getattr(args, "no_youtube", False),
            backlog_path=backlog_path,
            extra_source_urls=getattr(args, "source_url", None),
            resolve_google=not getattr(args, "no_google_resolve", False),
        )
        slug = research["slug"]
        register = claims_mod.build_claims(research, log=log)
        dossier, export, out_dir = _write_dossier_bundle(
            slug, research, register, output_dir=output_dir, quiet=getattr(args, "quiet", False))
        if not getattr(args, "quiet", False):
            print("LLM provider: none (dossier mode does not construct a provider)")
            print("Research package: %s" % paths.get("research"))
        return 0
    except (narrative_mod.NarrativeGenerationError, LLMError, FileNotFoundError, SystemExit) as e:
        if isinstance(e, SystemExit):
            raise
        print("\nDOSSIER STOPPED: %s" % getattr(e, "message", str(e)), file=sys.stderr)
        for err in getattr(e, "errors", []) or []:
            print("  - %s" % err, file=sys.stderr)
        return 2


def cmd_narrative(args):
    output_dir = (
        getattr(args, "output_dir", None)
        or os.environ.get("FOOTBALL_EDITORIAL_OUTPUT_DIR")
        or None
    )
    try:
        provider = make_provider(
            args.provider, model=args.model or None, endpoint=args.endpoint or None,
        )
    except LLMError as e:
        print("\nGENERATION STOPPED (LLM error: %s): %s" % (e.kind, e.message), file=sys.stderr)
        return 2
    research = research_mod.load_working_research(args.slug)
    try:
        register = _load_or_rebuild_claims_register(
            args.slug, research, quiet=not not args.quiet)
    except narrative_mod.NarrativeGenerationError as e:
        print("\nGENERATION STOPPED (%s): %s" % (e.kind, e.message), file=sys.stderr)
        print("No narrative file was written. Template fallback is disabled.", file=sys.stderr)
        return 2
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
    try:
        provider = make_provider(args.provider, model=args.model or None, endpoint=args.endpoint or None)
    except LLMError as e:
        print("\nGENERATION STOPPED (LLM error: %s): %s" % (e.kind, e.message), file=sys.stderr)
        return 2
    story = _resolve_story(args)
    research, paths = research_mod.build_research(
        story=story, topic=getattr(args, "topic", None),
        wiki_title=getattr(args, "wiki_title", None),
        log=_log if not args.quiet else None,
        max_full_articles=getattr(args, "max_articles", 6),
        central_question=getattr(args, "central_question", None),
        output_slug=getattr(args, "output_slug", None),
        extra_source_urls=getattr(args, "source_url", None),
    )
    _log("research: %d sources, %d full text" % (
        research["research_quality"]["source_count"], research["research_quality"]["full_text_source_count"]))
    register = claims_mod.build_claims(research, log=_log if not args.quiet else None)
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
    try:
        provider = make_provider(args.provider, model=args.model or None, endpoint=args.endpoint or None)
    except LLMError as e:
        print("LLM smoke stopped (LLM error: %s): %s" % (e.kind, e.message), file=sys.stderr)
        return 2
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
    p.add_argument("--no-youtube", action="store_true")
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
    p.add_argument("--source-url", action="append", default=[], help="extra public historical/official source URL; repeatable")
    p.add_argument("--quiet", action="store_true")
    p.set_defaults(func=cmd_research)

    p = sub.add_parser("claims", help="build the claims register for a research package")
    p.add_argument("slug")
    p.add_argument("--quiet", action="store_true")
    p.set_defaults(func=cmd_claims)

    p = sub.add_parser("dossier", help="discover, research, verify claims and build a dossier without an LLM")
    p.add_argument("slug", nargs="?", default=None)
    p.add_argument("--reuse-existing", action="store_true", help="use an existing package and working cache without discovery/research")
    p.add_argument("--no-discover", action="store_true", help="skip discovery and use an existing backlog story")
    p.add_argument("--no-google", action="store_true")
    p.add_argument("--no-direct", action="store_true")
    p.add_argument("--no-youtube", action="store_true")
    p.add_argument("--category", default=None)
    p.add_argument("--story-id", default=None)
    p.add_argument("--topic", default=None)
    p.add_argument("--wiki-title", default=None)
    p.add_argument("--central-question", default=None)
    p.add_argument("--max-articles", type=int, default=6)
    p.add_argument("--source-url", action="append", default=[], help="extra public historical/official source URL; repeatable")
    p.add_argument("--no-google-resolve", action="store_true", help="do not resolve Google News aggregator links")
    p.add_argument("--backlog", default=None)
    p.add_argument("--output-dir", default=None, help="isolated directory for dossier and editorial export")
    p.add_argument("--quiet", action="store_true")
    p.set_defaults(func=cmd_dossier)

    p = sub.add_parser("narrative", help="generate and validate the narrative for a story (explicit provider required)")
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

    p = sub.add_parser("run", help="research + claims + narrative for one story (explicit provider required)")
    p.add_argument("slug", nargs="?", default=None)
    p.add_argument("--story-id", default=None)
    p.add_argument("--topic", default=None)
    p.add_argument("--wiki-title", default=None)
    p.add_argument("--central-question", default=None)
    p.add_argument("--output-slug", default=None)
    p.add_argument("--category", default=None)
    p.add_argument("--max-articles", type=int, default=6)
    p.add_argument("--source-url", action="append", default=[], help="extra public historical/official source URL; repeatable")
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
