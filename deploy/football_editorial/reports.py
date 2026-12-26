"""Persisted validation and review reports for a generated narrative.

Reports are deliberately evidence-based and avoid storing extra verbatim source
text. Similarity is reported as scores and match lengths, not copied phrases.
"""

import json
import re
from collections import Counter
from pathlib import Path

from .common import (
    EDITORIAL_DIR,
    PROJECT_ROOT,
    QUOTE_WORD_LIMIT,
    normalise_text,
    now_iso,
    read_json,
    stem_tokens,
    tokenize,
    write_json,
    write_text,
)

GENERIC_TERMS = set("""
the a an and or of to in on at for from with by as is are was were be been being this that these those it its
new york city football club fc united league cup sport sports story stories collapse rise fall inside why how
what when where who which will can could may might not no one two three first last next more most many some all
""".split())


def _claim_text(c):
    return c.get("claim") or " ".join(c.get("claim_keywords") or [])


def _flat_paragraphs(narrative):
    out = []
    for section in narrative.get("sections", []) or []:
        if not isinstance(section, dict):
            continue
        for para in section.get("paragraphs", []) or []:
            if not isinstance(para, dict):
                continue
            out.append({
                "paragraph_index": len(out),
                "role": section.get("role"),
                "text": para.get("text") or "",
                "kind": para.get("kind"),
                "claim_ids": para.get("claim_ids") or [],
            })
    return out


def _words(text):
    return re.findall(r"[a-z0-9']+", normalise_text(text))


def _ngrams(words, n=5):
    if len(words) < n:
        return set()
    return {" ".join(words[i:i + n]) for i in range(len(words) - n + 1)}


def _longest_common_sequence(a, b):
    """Length of the longest contiguous common word sequence."""
    if not a or not b:
        return 0
    # Keep memory small: one row of DP values.
    prev = [0] * (len(b) + 1)
    best = 0
    for x in a:
        cur = [0] * (len(b) + 1)
        for j, y in enumerate(b, 1):
            if x == y:
                cur[j] = prev[j - 1] + 1
                if cur[j] > best:
                    best = cur[j]
        prev = cur
    return best


def _source_corpus(research, claims_register):
    claims_by_source = {}
    for c in claims_register.get("claims", []) or []:
        claims_by_source.setdefault(c.get("source_id"), []).append(c)
    corpus = {}
    for s in research.get("sources", []) or []:
        sid = s.get("source_id")
        excerpts = s.get("excerpts") or []
        claim_texts = [_claim_text(c) for c in claims_by_source.get(sid, []) if c.get("claim")]
        parts = []
        basis = []
        if excerpts:
            parts.extend(excerpts)
            basis.append("full_text_excerpts")
        if claim_texts:
            parts.extend(claim_texts)
            basis.append("claim_text")
        if not parts:
            parts.append(" ".join([s.get("title") or "", s.get("quote") or "",
                                   " ".join(c.get("claim_keywords") or [] for c in claims_by_source.get(sid, []))]))
            basis.append("metadata_only")
        corpus[sid] = {
            "source_id": sid,
            "publisher": s.get("publisher"),
            "title": s.get("title"),
            "text": " ".join(parts),
            "basis": "+".join(basis),
        }
    return corpus


def build_factual_validation(narrative, claims_register, research, validation_extra):
    """Build a per-paragraph factual validation report from validator output."""
    checks = validation_extra.get("checks", [])
    provenance = narrative.get("provenance", [])
    quote_budget = validation_extra.get("quote_budget", {})
    quote_events = validation_extra.get("quote_events", [])
    errors = list((narrative.get("quality") or {}).get("errors") or [])
    warnings = list((narrative.get("quality") or {}).get("warnings") or [])
    stats = (narrative.get("quality") or {}).get("stats") or {}
    prov_by_idx = {p.get("paragraph_index"): p for p in provenance}

    per_paragraph = []
    for chk in checks:
        idx = chk.get("paragraph_index")
        prov = prov_by_idx.get(idx, {})
        per_paragraph.append({
            "paragraph_index": idx,
            "role": chk.get("role"),
            "kind": chk.get("kind"),
            "claim_ids": chk.get("claim_ids") or [],
            "statuses": chk.get("statuses") or [],
            "publishers": sorted({c.get("publisher") for c in prov.get("claims", []) if c.get("publisher")}),
            "sources": prov.get("sources") or [],
            "numbers_grounded": chk.get("numbers_grounded", True),
            "dates_grounded": chk.get("dates_grounded", True),
            "entities_grounded": chk.get("entities_grounded", True),
            "sentences_supported": chk.get("sentences_supported", True),
            "quotes_valid": chk.get("quotes_valid", True),
            "causal_language_ok": chk.get("causal_language_ok", True),
            "chronology_ok": chk.get("chronology_ok", True),
            "status_rules_ok": chk.get("status_rules_ok", True),
            "errors": chk.get("errors") or [],
            "warnings": chk.get("warnings") or [],
        })

    def count_true(key):
        return sum(1 for p in per_paragraph if p.get(key))

    quote_budget_ok = all(
        qb.get("total_quote_words", 0) <= qb.get("limit", QUOTE_WORD_LIMIT)
        for qb in quote_budget.values()
    )
    verdict = "pass" if not errors and all(
        p.get("numbers_grounded") and p.get("dates_grounded") and p.get("entities_grounded")
        and p.get("sentences_supported") and p.get("quotes_valid") and p.get("causal_language_ok")
        and p.get("chronology_ok") and p.get("status_rules_ok")
        for p in per_paragraph
    ) and quote_budget_ok else "fail"

    return {
        "schema_version": 1,
        "generated_at": now_iso(),
        "slug": narrative.get("slug"),
        "verdict": verdict,
        "errors": errors,
        "warnings": warnings,
        "stats": {
            "paragraph_count": len(per_paragraph),
            "fact_paragraphs": stats.get("fact_paragraphs", 0),
            "background_paragraphs": stats.get("background_paragraphs", 0),
            "analysis_paragraphs": stats.get("analysis_paragraphs", 0),
            "attributed_paragraphs": stats.get("attributed_paragraphs", 0),
            "transition_paragraphs": stats.get("transition_paragraphs", 0),
            "claims_cited": stats.get("claims_cited", 0),
            "sources_cited": stats.get("sources_cited", 0),
            "numbers_grounded_paragraphs": count_true("numbers_grounded"),
            "dates_grounded_paragraphs": count_true("dates_grounded"),
            "entities_grounded_paragraphs": count_true("entities_grounded"),
            "sentences_supported_paragraphs": count_true("sentences_supported"),
            "quotes_valid_paragraphs": count_true("quotes_valid"),
            "causal_language_ok_paragraphs": count_true("causal_language_ok"),
            "chronology_ok_paragraphs": count_true("chronology_ok"),
            "status_rules_ok_paragraphs": count_true("status_rules_ok"),
        },
        "quote_budget": quote_budget,
        "quote_budget_ok": quote_budget_ok,
        "quote_events": quote_events,
        "per_paragraph": per_paragraph,
        "provenance": provenance,
    }


def render_factual_validation_md(report):
    lines = [
        "# Factual validation: %s" % report.get("slug"),
        "",
        "- Generated: %s" % report.get("generated_at"),
        "- Verdict: **%s**" % report.get("verdict"),
        "- Errors: %d; warnings: %d" % (len(report.get("errors") or []), len(report.get("warnings") or [])),
        "- Quote budget ok: %s" % report.get("quote_budget_ok"),
        "",
        "## Checks by paragraph",
        "",
        "| # | Role | Kind | Claims | Statuses | Numbers | Dates | Entities | Sentences | Quotes | Causal | Chronology | Status rules |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for p in report.get("per_paragraph", []):
        def mark(key):
            return "ok" if p.get(key) else "FAIL"
        lines.append("| %d | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s |" % (
            p.get("paragraph_index"), p.get("role"), p.get("kind"),
            ", ".join(p.get("claim_ids") or []) or "-",
            ", ".join(p.get("statuses") or []) or "-",
            mark("numbers_grounded"), mark("dates_grounded"), mark("entities_grounded"),
            mark("sentences_supported"), mark("quotes_valid"), mark("causal_language_ok"),
            mark("chronology_ok"), mark("status_rules_ok"),
        ))
    lines += ["", "## Errors", ""]
    lines += ["- %s" % e for e in (report.get("errors") or [])] if report.get("errors") else ["- None."]
    lines += ["", "## Warnings", ""]
    lines += ["- %s" % w for w in (report.get("warnings") or [])] if report.get("warnings") else ["- None."]
    lines += ["", "## Quote budget", "", "| Source | Research excerpt | Script quotes | Total | Limit |", "| --- | --- | --- | --- | --- |"]
    for sid, qb in sorted((report.get("quote_budget") or {}).items()):
        lines.append("| %s | %d | %d | %d | %d |" % (
            sid, qb.get("research_quote_words", 0), qb.get("script_quote_words", 0),
            qb.get("total_quote_words", 0), qb.get("limit", QUOTE_WORD_LIMIT),
        ))
    lines += ["", "## Paragraph-to-claim provenance", "", "| # | Role | Kind | Claim IDs | Publishers | Sources |", "| --- | --- | --- | --- | --- | --- |"]
    for p in report.get("provenance", []):
        lines.append("| %d | %s | %s | %s | %s | %s |" % (
            p.get("paragraph_index"), p.get("role"), p.get("kind"),
            ", ".join(p.get("claim_ids") or []) or "-",
            ", ".join(sorted({c.get("publisher") or "" for c in p.get("claims", []) if c.get("publisher")})) or "-",
            ", ".join(p.get("sources") or []) or "-",
        ))
    lines.append("")
    return "\n".join(lines)


def build_similarity_report(narrative, research, claims_register):
    """Compare script paragraphs with source excerpts/claims without storing copied text."""
    corpus = _source_corpus(research, claims_register)
    corpus_words = {sid: _words(item["text"]) for sid, item in corpus.items()}
    corpus_5 = {sid: _ngrams(words, 5) for sid, words in corpus_words.items()}
    paragraphs = _flat_paragraphs(narrative)
    prov_by_idx = {p.get("paragraph_index"): p for p in narrative.get("provenance", []) or []}

    matches = []
    flagged = 0
    severe = 0
    all_script_5 = set()
    for p in paragraphs:
        words = _words(p["text"])
        p5 = _ngrams(words, 5)
        all_script_5 |= p5
        candidates = []
        for sid, s5 in corpus_5.items():
            if not p5 or not s5:
                containment = 0.0
                jacc = 0.0
                shared = 0
            else:
                shared = len(p5 & s5)
                containment = shared / float(len(p5))
                jacc = shared / float(len(p5 | s5))
            if shared or containment:
                candidates.append((containment, jacc, sid))
        candidates.sort(reverse=True)
        top = []
        for containment, jacc, sid in candidates[:5]:
            lcs = _longest_common_sequence(words, corpus_words.get(sid, []))
            top.append({
                "source_id": sid,
                "publisher": corpus.get(sid, {}).get("publisher"),
                "five_gram_containment": round(containment, 3),
                "five_gram_jaccard": round(jacc, 3),
                "longest_common_words": lcs,
            })
        top.sort(key=lambda x: (-x["longest_common_words"], -x["five_gram_containment"]))
        best = top[0] if top else None
        is_flagged = bool(best and (best["longest_common_words"] >= 8 or best["five_gram_containment"] >= 0.40))
        is_severe = bool(best and (best["longest_common_words"] >= 12 or best["five_gram_containment"] >= 0.60))
        if is_flagged:
            flagged += 1
        if is_severe:
            severe += 1
        prov = prov_by_idx.get(p["paragraph_index"], {})
        matches.append({
            "paragraph_index": p["paragraph_index"],
            "role": p["role"],
            "kind": p["kind"],
            "claim_ids": p["claim_ids"],
            "cited_source_ids": prov.get("sources") or [],
            "word_count": len(words),
            "max_five_gram_containment": best["five_gram_containment"] if best else 0.0,
            "max_longest_common_words": best["longest_common_words"] if best else 0,
            "flagged": is_flagged,
            "severe": is_severe,
            "top_matches": top[:3],
        })

    union_5 = set()
    for s5 in corpus_5.values():
        union_5 |= s5
    script_shared = len(all_script_5 & union_5)
    script_containment = round(script_shared / float(len(all_script_5)), 3) if all_script_5 else 0.0
    quote_budget = (narrative.get("quality") or {}).get("quote_budget") or {}
    quote_budget_ok = all(
        qb.get("total_quote_words", 0) <= qb.get("limit", QUOTE_WORD_LIMIT)
        for qb in quote_budget.values()
    ) if quote_budget else True
    if severe or not quote_budget_ok:
        verdict = "fail"
    elif flagged:
        verdict = "review"
    else:
        verdict = "pass"
    basis_counts = Counter(item["basis"] for item in corpus.values())
    return {
        "schema_version": 1,
        "generated_at": now_iso(),
        "slug": narrative.get("slug"),
        "verdict": verdict,
        "method": "Five-word shingle containment/Jaccard and longest contiguous common word sequence between each script paragraph and each source corpus (excerpts + claim sentences when available). No matched source text is persisted in this report.",
        "corpus_basis_counts": dict(basis_counts),
        "summary": {
            "paragraph_count": len(paragraphs),
            "flagged_paragraphs": flagged,
            "severe_paragraphs": severe,
            "script_five_gram_containment_in_any_source": script_containment,
            "max_paragraph_five_gram_containment": max((m["max_five_gram_containment"] for m in matches), default=0.0),
            "max_paragraph_longest_common_words": max((m["max_longest_common_words"] for m in matches), default=0),
            "quote_budget_ok": quote_budget_ok,
        },
        "quote_budget": quote_budget,
        "paragraphs": matches,
    }


def render_similarity_report_md(report):
    s = report.get("summary") or {}
    lines = [
        "# Source-to-script similarity report: %s" % report.get("slug"),
        "",
        "- Generated: %s" % report.get("generated_at"),
        "- Verdict: **%s**" % report.get("verdict"),
        "- Method: %s" % report.get("method"),
        "- Corpus basis: %s" % ", ".join("%s=%d" % (k, v) for k, v in sorted((report.get("corpus_basis_counts") or {}).items())),
        "- Paragraphs: %d; flagged: %d; severe: %d" % (
            s.get("paragraph_count", 0), s.get("flagged_paragraphs", 0), s.get("severe_paragraphs", 0)),
        "- Script 5-gram containment in any source: %.3f" % s.get("script_five_gram_containment_in_any_source", 0.0),
        "- Max paragraph 5-gram containment: %.3f" % s.get("max_paragraph_five_gram_containment", 0.0),
        "- Max paragraph longest common word sequence: %d" % s.get("max_paragraph_longest_common_words", 0),
        "- Quote budget ok: %s" % s.get("quote_budget_ok"),
        "",
        "## Paragraph matches",
        "",
        "| # | Role | Kind | Words | Max 5-gram containment | Longest common words | Flagged | Top source |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for m in report.get("paragraphs", []):
        top = (m.get("top_matches") or [{}])[0]
        lines.append("| %d | %s | %s | %d | %.3f | %d | %s | %s (%s) |" % (
            m.get("paragraph_index"), m.get("role"), m.get("kind"), m.get("word_count", 0),
            m.get("max_five_gram_containment", 0.0), m.get("max_longest_common_words", 0),
            "yes" if m.get("flagged") else "no",
            top.get("source_id") or "-", top.get("publisher") or "-",
        ))
    lines += ["", "## Quote budget", "", "| Source | Research excerpt | Script quotes | Total | Limit |", "| --- | --- | --- | --- | --- |"]
    for sid, qb in sorted((report.get("quote_budget") or {}).items()):
        lines.append("| %s | %d | %d | %d | %d |" % (
            sid, qb.get("research_quote_words", 0), qb.get("script_quote_words", 0),
            qb.get("total_quote_words", 0), qb.get("limit", QUOTE_WORD_LIMIT),
        ))
    lines.append("")
    return "\n".join(lines)


def _other_story_terms(slug, topic):
    terms = set()
    backlog = read_json(EDITORIAL_DIR / "backlog.json", {}) or {}
    for story in backlog.get("stories", []) or []:
        if not isinstance(story, dict):
            continue
        if story.get("slug") == slug:
            continue
        title = story.get("title") or ""
        if topic and normalise_text(title) == normalise_text(topic):
            continue
        for tok in tokenize(title):
            if tok not in GENERIC_TERMS and len(tok) >= 4:
                terms.add(tok)
        for tok in tokenize(story.get("slug") or ""):
            if tok not in GENERIC_TERMS and len(tok) >= 4:
                terms.add(tok)
    return terms


def _other_channel_terms():
    terms = set()
    names = ["drift into nature"]
    channel_dir = PROJECT_ROOT / "config" / "channels"
    if channel_dir.exists():
        for path in channel_dir.glob("*.json"):
            data = read_json(path, {}) or {}
            ch = data.get("channel") if isinstance(data, dict) else None
            if not isinstance(ch, dict):
                continue
            slug = (ch.get("slug") or "").lower()
            if slug == "footbaplays":
                continue
            for key in ("name", "slug", "handle"):
                val = ch.get(key)
                if val:
                    names.append(str(val).lower().lstrip("@"))
    for name in names:
        for tok in tokenize(name):
            if tok not in GENERIC_TERMS and len(tok) >= 4:
                terms.add(tok)
    return terms, names


def build_topic_contamination_report(narrative, research, claims_register):
    """Check the script for off-topic entities, other stories/channels and meta leaks."""
    from .narrative import META_LEAK_PATTERNS, _extract_entities

    claims = claims_register.get("claims", []) or []
    claims_by_id = {c.get("claim_id"): c for c in claims}
    sources_by_id = {s.get("source_id"): s for s in research.get("sources", []) or []}
    scope_text = " ".join([
        research.get("topic") or "",
        research.get("central_question") or "",
        " ".join(research.get("strong_terms") or []),
        " ".join(s.get("title") or "" for s in research.get("sources", []) or []),
        " ".join(" ".join(c.get("claim_keywords") or []) for c in claims),
        " ".join(_claim_text(c) for c in claims if c.get("claim")),
    ])
    scope_terms = set(tokenize(scope_text)) | stem_tokens(tokenize(scope_text))
    other_story = _other_story_terms(narrative.get("slug"), research.get("topic"))
    other_channel, other_channel_names = _other_channel_terms()
    meta_terms = ["footbaplays", "socialaistudio", "drift into nature", "template mode",
                  "generated by ai", "language model", "narrative engine"]
    forbidden = ["in today's fast-paced world", "in this video", "welcome back", "delve",
                 "unlock", "tapestry", "crucial", "game-changer", "game changer",
                 "navigate the complex", "it's important to note", "in conclusion", "embark",
                 "harness", "landscape of", "let's dive in", "you won't believe", "unbelievable",
                 "insane", "mind-blowing", "the rest is history", "little did they know",
                 "what happened next will shock you", "bucket hat", "sources say"]

    flags = []
    paragraphs = _flat_paragraphs(narrative)
    prov_by_idx = {p.get("paragraph_index"): p for p in narrative.get("provenance", []) or []}
    for p in paragraphs:
        idx = p["paragraph_index"]
        text = p["text"]
        low = normalise_text(text)
        prov = prov_by_idx.get(idx, {})
        cited = [claims_by_id[cid] for cid in p["claim_ids"] if cid in claims_by_id]
        cited_text = " ".join(
            [_claim_text(c) for c in cited]
            + [" ".join(c.get("claim_keywords") or []) for c in cited]
            + [c.get("publisher") or "" for c in cited]
        )
        cited_low = normalise_text(cited_text)
        seen_terms = set()

        def add_flag(term, reason):
            key = (idx, term.lower(), reason)
            if key in seen_terms:
                return
            seen_terms.add(key)
            flags.append({
                "paragraph_index": idx,
                "term": term,
                "reason": reason,
                "cited_claim_ids": p["claim_ids"],
            })

        for pat in META_LEAK_PATTERNS:
            m = re.search(pat, text, flags=re.I)
            if m:
                add_flag(m.group(0), "meta/generator term")
        for phrase in meta_terms + forbidden:
            if phrase in low:
                add_flag(phrase, "meta/generator or forbidden term")
        for name in other_channel_names:
            if name and name in low:
                add_flag(name, "other channel term")
        for tok in other_story:
            if re.search(r"\b" + re.escape(tok) + r"\b", low) and tok not in scope_terms:
                add_flag(tok, "other story term")
        for tok in other_channel:
            if re.search(r"\b" + re.escape(tok) + r"\b", low) and tok not in scope_terms:
                add_flag(tok, "other channel term")
        for ent in _extract_entities(text):
            ent_low = ent.lower()
            if ent_low in scope_terms or ent_low in cited_low:
                continue
            if ent_low in other_story:
                add_flag(ent, "other story term")
            elif ent_low in other_channel:
                add_flag(ent, "other channel term")
            else:
                add_flag(ent, "not in story evidence")

    cited_claim_ids = {cid for p in paragraphs for cid in p["claim_ids"]}
    invalid_claims = sorted(cid for cid in cited_claim_ids if cid not in claims_by_id)
    cited_source_ids = set()
    for prov in narrative.get("provenance", []) or []:
        for c in prov.get("claims", []) or []:
            if c.get("source_id"):
                cited_source_ids.add(c["source_id"])
    invalid_sources = sorted(sid for sid in cited_source_ids if sid not in sources_by_id)
    verdict = "pass" if not flags and not invalid_claims and not invalid_sources else "fail"
    return {
        "schema_version": 1,
        "generated_at": now_iso(),
        "slug": narrative.get("slug"),
        "verdict": verdict,
        "flagged_count": len(flags),
        "flags": flags,
        "checks": {
            "cited_claims_valid": not invalid_claims,
            "invalid_claim_ids": invalid_claims,
            "cited_sources_valid": not invalid_sources,
            "invalid_source_ids": invalid_sources,
            "other_story_terms_checked": len(other_story),
            "other_channel_terms_checked": len(other_channel),
            "scope_terms_count": len(scope_terms),
            "meta_patterns_checked": len(META_LEAK_PATTERNS),
        },
        "method": "Flags meta/generator terms, forbidden phrases, other channel names, other backlog story terms, and capitalised names/places not present in the story's research package or the paragraph's cited claims.",
    }


def render_topic_contamination_md(report):
    lines = [
        "# Topic-contamination report: %s" % report.get("slug"),
        "",
        "- Generated: %s" % report.get("generated_at"),
        "- Verdict: **%s**" % report.get("verdict"),
        "- Flagged terms: %d" % report.get("flagged_count", 0),
        "- Method: %s" % report.get("method"),
        "- Checks: %s" % json.dumps(report.get("checks", {}), ensure_ascii=False),
        "",
        "## Flags",
        "",
    ]
    if not report.get("flags"):
        lines.append("- None.")
    for f in report.get("flags", []):
        lines.append("- Paragraph %s: **%s** — %s (cited: %s)" % (
            f.get("paragraph_index"), f.get("term"), f.get("reason"),
            ", ".join(f.get("cited_claim_ids") or []) or "-",
        ))
    lines.append("")
    return "\n".join(lines)


def build_editorial_assessment(narrative, research, claims_register, factual, similarity, contamination):
    """Objective structural assessment; explicitly not a claim of editorial excellence."""
    quality = narrative.get("quality") or {}
    stats = quality.get("stats") or {}
    sections = narrative.get("sections", []) or []
    roles = [s.get("role") for s in sections if isinstance(s, dict)]
    paragraphs = _flat_paragraphs(narrative)
    hook = paragraphs[0] if paragraphs else None
    conclusion = paragraphs[-1] if paragraphs else None
    prov_by_idx = {p.get("paragraph_index"): p for p in narrative.get("provenance", []) or []}
    hook_prov = prov_by_idx.get(hook["paragraph_index"], {}) if hook else {}
    conclusion_prov = prov_by_idx.get(conclusion["paragraph_index"], {}) if conclusion else {}
    cited_statuses = Counter()
    for p in narrative.get("provenance", []) or []:
        for c in p.get("claims", []) or []:
            cited_statuses[c.get("verification_status")] += 1
    warnings = quality.get("warnings") or []
    filler_warnings = [w for w in warnings if "filler phrase" in w]
    word_count = narrative.get("narration_word_count", stats.get("word_count", 0))
    avg_sentence = stats.get("average_sentence_words", 0)
    max_repeat = stats.get("max_five_word_repeat", 0)

    checklist = [
        {
            "item": "length_900_1500",
            "pass": 900 <= word_count <= 1500,
            "note": "%d words" % word_count,
        },
        {
            "item": "opening_hook_grounded",
            "pass": bool(hook and hook.get("claim_ids") and hook.get("kind") != "transition"
                         and hook_prov.get("numbers_grounded", True)),
            "note": "hook kind=%s, claims=%s" % (
                hook.get("kind") if hook else None,
                ", ".join(hook.get("claim_ids") or []) if hook else "-"),
        },
        {
            "item": "central_question_present",
            "pass": bool(narrative.get("central_question")) and "question" in roles,
            "note": narrative.get("central_question") or "-",
        },
        {
            "item": "logical_progression_roles",
            "pass": all(r in roles for r in ("hook", "question", "context", "background", "evidence",
                                             "analysis", "consequences", "conclusion")),
            "note": "roles: %s" % ", ".join(str(r) for r in roles),
        },
        {
            "item": "historical_context",
            "pass": stats.get("background_paragraphs", 0) >= 1,
            "note": "%d background paragraph(s)" % stats.get("background_paragraphs", 0),
        },
        {
            "item": "evidence_vs_analysis_separation",
            "pass": stats.get("fact_paragraphs", 0) >= 2 and stats.get("analysis_paragraphs", 0) >= 1,
            "note": "fact=%d, attributed=%d, analysis=%d" % (
                stats.get("fact_paragraphs", 0), stats.get("attributed_paragraphs", 0),
                stats.get("analysis_paragraphs", 0)),
        },
        {
            "item": "natural_narration_metrics",
            "pass": avg_sentence <= 28 and max_repeat <= 3 and not filler_warnings,
            "note": "avg sentence %.1f words; max 5-word repeat %d; filler warnings %d" % (
                avg_sentence, max_repeat, len(filler_warnings)),
        },
        {
            "item": "conclusion_answers_question",
            "pass": bool(conclusion and conclusion.get("claim_ids") and conclusion_prov.get("claim_ids")),
            "note": "conclusion kind=%s, claims=%s" % (
                conclusion.get("kind") if conclusion else None,
                ", ".join(conclusion.get("claim_ids") or []) if conclusion else "-"),
        },
        {
            "item": "provenance_complete",
            "pass": len(narrative.get("provenance", []) or []) == len(paragraphs) and all(
                p.get("claim_ids") for p in paragraphs if p.get("kind") in ("fact", "background", "analysis", "attributed")
            ),
            "note": "%d provenance entries for %d paragraphs" % (
                len(narrative.get("provenance", []) or []), len(paragraphs)),
        },
        {
            "item": "factual_validation_pass",
            "pass": factual.get("verdict") == "pass",
            "note": "verdict=%s" % factual.get("verdict"),
        },
        {
            "item": "quote_budget_ok",
            "pass": bool(factual.get("quote_budget_ok")),
            "note": "limit %d words per source across persisted package" % QUOTE_WORD_LIMIT,
        },
        {
            "item": "similarity_review",
            "pass": similarity.get("verdict") == "pass",
            "note": "verdict=%s; flagged paragraphs=%d" % (
                similarity.get("verdict"), (similarity.get("summary") or {}).get("flagged_paragraphs", 0)),
        },
        {
            "item": "topic_contamination_pass",
            "pass": contamination.get("verdict") == "pass",
            "note": "verdict=%s; flags=%d" % (contamination.get("verdict"), contamination.get("flagged_count", 0)),
        },
    ]
    critical = {"length_900_1500", "opening_hook_grounded", "logical_progression_roles",
                "evidence_vs_analysis_separation", "factual_validation_pass",
                "quote_budget_ok", "topic_contamination_pass"}
    if any(not c["pass"] for c in checklist if c["item"] in critical):
        verdict = "fail"
    elif any(not c["pass"] for c in checklist):
        verdict = "review"
    else:
        verdict = "pass"
    return {
        "schema_version": 1,
        "generated_at": now_iso(),
        "slug": narrative.get("slug"),
        "verdict": verdict,
        "disclaimer": "This is an automated structural assessment, not a judgment of editorial excellence. Human editorial review is required.",
        "metrics": {
            "title": narrative.get("title"),
            "structure_name": narrative.get("structure_name"),
            "thesis": narrative.get("thesis"),
            "word_count": word_count,
            "estimated_duration_minutes": narrative.get("estimated_duration_minutes"),
            "section_count": len(sections),
            "paragraph_count": len(paragraphs),
            "roles": roles,
            "fact_paragraphs": stats.get("fact_paragraphs", 0),
            "background_paragraphs": stats.get("background_paragraphs", 0),
            "analysis_paragraphs": stats.get("analysis_paragraphs", 0),
            "attributed_paragraphs": stats.get("attributed_paragraphs", 0),
            "transition_paragraphs": stats.get("transition_paragraphs", 0),
            "claims_cited": stats.get("claims_cited", 0),
            "sources_cited": stats.get("sources_cited", 0),
            "cited_status_counts": dict(cited_statuses),
            "average_sentence_words": avg_sentence,
            "max_five_word_repeat": max_repeat,
            "filler_warnings": len(filler_warnings),
            "similarity_verdict": similarity.get("verdict"),
            "contamination_verdict": contamination.get("verdict"),
            "factual_verdict": factual.get("verdict"),
        },
        "checklist": checklist,
        "warnings": warnings,
    }


def render_editorial_assessment_md(report):
    m = report.get("metrics") or {}
    lines = [
        "# Editorial quality assessment (structural): %s" % report.get("slug"),
        "",
        "- Generated: %s" % report.get("generated_at"),
        "- Verdict: **%s**" % report.get("verdict"),
        "- Disclaimer: %s" % report.get("disclaimer"),
        "- Title: %s" % (m.get("title") or "-"),
        "- Structure: %s" % (m.get("structure_name") or "-"),
        "- Thesis: %s" % (m.get("thesis") or "-"),
        "- Words: %s; estimated duration: %s min" % (m.get("word_count"), m.get("estimated_duration_minutes")),
        "- Sections: %s; paragraphs: %s" % (m.get("section_count"), m.get("paragraph_count")),
        "- Fact/background/analysis/attributed/transition: %s/%s/%s/%s/%s" % (
            m.get("fact_paragraphs"), m.get("background_paragraphs"), m.get("analysis_paragraphs"),
            m.get("attributed_paragraphs"), m.get("transition_paragraphs")),
        "- Claims cited: %s; sources cited: %s" % (m.get("claims_cited"), m.get("sources_cited")),
        "- Cited status counts: %s" % ", ".join("%s=%d" % (k, v) for k, v in sorted((m.get("cited_status_counts") or {}).items())),
        "- Average sentence: %s words; max 5-word repeat: %s; filler warnings: %s" % (
            m.get("average_sentence_words"), m.get("max_five_word_repeat"), m.get("filler_warnings")),
        "- Factual validation: %s; similarity: %s; contamination: %s" % (
            m.get("factual_verdict"), m.get("similarity_verdict"), m.get("contamination_verdict")),
        "",
        "## Checklist",
        "",
        "| Item | Pass | Note |",
        "| --- | --- | --- |",
    ]
    for c in report.get("checklist", []):
        lines.append("| %s | %s | %s |" % (
            c.get("item"), "yes" if c.get("pass") else "NO", str(c.get("note") or "").replace("|", "\\|")))
    lines += ["", "## Warnings", ""]
    lines += ["- %s" % w for w in (report.get("warnings") or [])] if report.get("warnings") else ["- None."]
    lines.append("")
    return "\n".join(lines)


def build_generation_receipt(narrative, provider_meta, result_meta, research, claims_register,
                             selection_trace=None, prompt_chars=None):
    model = narrative.get("model") or {}
    selected_ids = []
    latest_sources = []
    latest_selected = 0
    latest_total = 0
    if selection_trace:
        selected_ids = [t.get("claim_id") for t in selection_trace if t.get("selected")]
        full_dates = [
            s.get("published_date") for s in research.get("sources", []) or []
            if s.get("has_full_text") and s.get("source_tier") != "encyclopedia" and s.get("published_date")
        ]
        latest_date = max(full_dates) if full_dates else None
        latest_sources = sorted({
            s.get("source_id") for s in research.get("sources", []) or []
            if s.get("has_full_text") and s.get("source_tier") != "encyclopedia"
            and s.get("published_date") == latest_date
        }) if latest_date else []
        latest_claims = [
            c.get("claim_id") for c in claims_register.get("claims", []) or []
            if c.get("source_id") in latest_sources
        ]
        latest_total = len(latest_claims)
        latest_selected = len([cid for cid in latest_claims if cid in set(selected_ids)])
    return {
        "schema_version": 1,
        "generated_at": now_iso(),
        "slug": narrative.get("slug"),
        "generation_method": narrative.get("generation_method"),
        "llm_generated": narrative.get("llm_generated"),
        "provider": narrative.get("provider"),
        "endpoint_host": model.get("endpoint_host"),
        "model": model.get("model"),
        "model_returned": model.get("model_returned"),
        "request_id": model.get("request_id"),
        "usage": model.get("usage"),
        "finish_reason": model.get("finish_reason"),
        "rate_limit": model.get("rate_limit"),
        "token_source": model.get("token_source"),
        "reasoning_effort": model.get("reasoning_effort"),
        "reasoning_format": model.get("reasoning_format"),
        "max_completion_tokens": model.get("max_completion_tokens"),
        "temperature": model.get("temperature"),
        "transport_attempts": model.get("transport_attempts"),
        "validation_attempts": model.get("validation_attempts"),
        "is_template_fallback": model.get("is_template_fallback"),
        "generated_by": model.get("generated_by"),
        "prompt_chars": prompt_chars,
        "prompt_tokens_estimated": (narrative.get("generation_receipt") or {}).get("prompt_tokens_estimated"),
        "requested_completion_tokens": (narrative.get("generation_receipt") or {}).get("requested_completion_tokens"),
        "attempt_history": (narrative.get("generation_receipt") or {}).get("attempt_history") or [],
        "selection": {
            "selected_count": len(selected_ids),
            "selected_claim_ids": selected_ids,
            "latest_full_text_source_ids": latest_sources,
            "latest_full_text_claim_count": latest_total,
            "latest_full_text_selected_count": latest_selected,
        },
        "quality": {
            "verdict": (narrative.get("quality") or {}).get("verdict"),
            "stats": (narrative.get("quality") or {}).get("stats"),
        },
        "artifacts": [
            "research.json", "sources.json", "claims.json", "claims.md",
            "dossier.json", "dossier.md", "selection-trace.json",
            "narrative.json", "script.txt", "report.md",
            "factual-validation.json", "factual-validation.md",
            "similarity-report.json", "similarity-report.md",
            "topic-contamination-report.json", "topic-contamination-report.md",
            "editorial-assessment.json", "editorial-assessment.md",
            "generation-receipt.json",
        ],
    }


def build_failure_diagnostics(slug, kind, message, errors, attempts, provider_meta,
                              research=None, claims_register=None, selection_trace=None,
                              error_details=None, attempt_history=None):
    selected_ids = [t.get("claim_id") for t in (selection_trace or []) if t.get("selected")]
    return {
        "schema_version": 1,
        "generated_at": now_iso(),
        "slug": slug,
        "status": "failed",
        "kind": kind,
        "message": message,
        "errors": errors or [],
        "attempts": attempts,
        "attempt_history": attempt_history or [],
        "provider": provider_meta or {},
        "error_details": error_details or {},
        "selection": {
            "selected_count": len(selected_ids),
            "selected_claim_ids": selected_ids,
        },
        "research_quality": (research or {}).get("research_quality", {}),
        "claims_total": (claims_register or {}).get("total_claims"),
        "claims_status_counts": (claims_register or {}).get("status_counts", {}),
        "note": "Generation failed closed. No narrative.json or script.txt was written. No template fallback exists.",
    }


def write_all_reports(story_dir, narrative, research, claims_register, validation_extra,
                      selection_trace=None, prompt_chars=None):
    factual = build_factual_validation(narrative, claims_register, research, validation_extra)
    similarity = build_similarity_report(narrative, research, claims_register)
    contamination = build_topic_contamination_report(narrative, research, claims_register)
    editorial = build_editorial_assessment(narrative, research, claims_register, factual, similarity, contamination)
    receipt = build_generation_receipt(
        narrative, narrative.get("model") or {}, narrative.get("model") or {},
        research, claims_register, selection_trace=selection_trace, prompt_chars=prompt_chars,
    )
    write_json(story_dir / "factual-validation.json", factual)
    write_text(story_dir / "factual-validation.md", render_factual_validation_md(factual))
    write_json(story_dir / "similarity-report.json", similarity)
    write_text(story_dir / "similarity-report.md", render_similarity_report_md(similarity))
    write_json(story_dir / "topic-contamination-report.json", contamination)
    write_text(story_dir / "topic-contamination-report.md", render_topic_contamination_md(contamination))
    write_json(story_dir / "editorial-assessment.json", editorial)
    write_text(story_dir / "editorial-assessment.md", render_editorial_assessment_md(editorial))
    write_json(story_dir / "generation-receipt.json", receipt)
    return {
        "factual": factual,
        "similarity": similarity,
        "contamination": contamination,
        "editorial": editorial,
        "receipt": receipt,
    }
