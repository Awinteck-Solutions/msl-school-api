/**
 * Final hand-layout pass for remaining still-to-do rows.
 * Uses live DB content + instruction heuristics.
 */
import * as fs from "fs";
import * as path from "path";
import * as dotenv from "dotenv";
import mongoose from "mongoose";

dotenv.config();

const PACK = path.resolve(process.cwd(), "../developer_file/_apply_pack");
const BASE = (
  process.env.LESSON_FILES_BASE_URL ||
  "https://mslbucketmain.s3.us-east-1.amazonaws.com/"
).replace(/\/$/, "");

function loadJson<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(PACK, name), "utf8")) as T;
}

function escapeHtml(s: string) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function figureHtml(fileName: string) {
  const base = path.basename(String(fileName).replace(/^images\//, ""));
  const url = `${BASE}/past-questions/figures/${base}`;
  return `<figure><img src="${url}" alt="Exhibit" style="max-width:100%;height:auto"/><figcaption>Exhibit</figcaption></figure>`;
}

function toHtml(raw: string): string {
  let text = String(raw || "").replace(/\r\n/g, "\n").trim();
  if (!text) return "";
  const onlyImg = text.match(/^\[IMAGE:\s*([^\]]+)\]$/i);
  if (onlyImg) return figureHtml(onlyImg[1].trim());
  if (/^\s*\[TABLE\]/i.test(text)) {
    const lines = text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && l !== "[TABLE]");
    const rows = lines.map((l) => l.split("|").map((c) => c.trim()));
    return `<table border="1" cellpadding="4" cellspacing="0">${rows
      .map((cells, i) => {
        const tag = i === 0 ? "th" : "td";
        return `<tr>${cells
          .map((c) => `<${tag}>${inline(c)}</${tag}>`)
          .join("")}</tr>`;
      })
      .join("")}</table>`;
  }
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${p.split("\n").map(inline).join("<br/>")}</p>`)
    .join("\n");
}

function inline(s: string) {
  return escapeHtml(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function htmlToPlain(html: string) {
  return String(html || "")
    .replace(/<figure>[\s\S]*?<\/figure>/gi, "\n[figure]\n")
    .replace(/<\/(p|div|h[1-6]|li|tr|br\s*\/?)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function strip(s: string) {
  return String(s || "")
    .replace(/\*\*/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\^?\((th|st|nd|rd)\)/gi, "$1")
    .replace(/\|/g, " ")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function fieldMap(field: string) {
  const f = String(field || "");
  if (f.startsWith("question")) return { plain: "question", html: "questionHtml" };
  if (f.startsWith("answerNotes"))
    return { plain: "answerNotes", html: "answerNotesHtml" };
  if (f.startsWith("answer")) return { plain: "answer", html: "answerHtml" };
  return null;
}

function flexReplace(hay: string, needle: string, repl: string): string | null {
  if (!hay || !needle) return null;
  if (hay.includes(needle)) {
    return hay.replace(needle, repl);
  }
  const n = strip(needle);
  if (n.length < 4) return null;
  const re = new RegExp(
    n
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+"),
    "i"
  );
  if (!re.test(hay)) return null;
  return hay.replace(re, repl);
}

function tokenReplace(hay: string, needle: string, repl: string): string | null {
  const tokens = strip(needle)
    .split(" ")
    .filter((w) => w.length > 2)
    .slice(0, 12);
  if (tokens.length < 2) return flexReplace(hay, needle, repl);
  const re = new RegExp(
    tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"),
    "i"
  );
  if (!re.test(hay)) return flexReplace(hay, needle, repl);
  return hay.replace(re, repl);
}

function quotedFromInstr(instr: string): string[] {
  const out: string[] = [];
  for (const m of String(instr || "").matchAll(/["“]([^"”]+)["”]/g)) {
    out.push(m[1]);
  }
  return out;
}

async function main() {
  const dry = process.argv.includes("--dry");
  const remainIn = loadJson<any[]>("final_still.json");
  const changes = loadJson<any[]>("changes.json");
  const todo = loadJson<any[]>("todo.json");
  const byRef = new Map(changes.map((c) => [c.ref, c]));
  const todoByRef = new Map(todo.map((t) => [t.ref, t]));

  await mongoose.connect(process.env.DB_URL!);
  const items = mongoose.connection.db!.collection("pastquestionitems");

  let applied = 0;
  const left: any[] = [];
  const appliedRefs: string[] = [];

  for (const s of remainIn) {
    const row = byRef.get(s.ref);
    if (!row) {
      left.push({ ...s, reason: "no_change_row" });
      continue;
    }
    const map = fieldMap(s.field || row.field);
    if (!map) {
      left.push({ ...s, reason: "bad_field" });
      continue;
    }
    if (!/^[0-9a-f]{24}$/i.test(String(s.itemId || row.itemId || ""))) {
      left.push({ ...s, reason: "bad_item" });
      continue;
    }
    const itemId = String(s.itemId || row.itemId);
    const item = await items.findOne({
      _id: new mongoose.Types.ObjectId(itemId),
    });
    if (!item) {
      left.push({ ...s, reason: "missing_item" });
      continue;
    }

    const kind = String((todoByRef.get(s.ref) || {}).kind || s.kind || "");
    const instr = String(row.instruction || "");
    const current = String(row.current || "");
    const changeTo = String(row.changeTo || "");
    let plain = String((item as any)[map.plain] || "");
    let html = String((item as any)[map.html] || "");
    const quotes = quotedFromInstr(instr);

    let nextPlain = plain;
    let nextHtml = html;
    let ok = false;
    let how = "";

    // Already applied?
    if (
      changeTo &&
      strip(changeTo).length > 20 &&
      (strip(plain).includes(strip(changeTo).slice(0, 50)) ||
        strip(htmlToPlain(html)).includes(strip(changeTo).slice(0, 50)))
    ) {
      applied++;
      appliedRefs.push(s.ref + ":already");
      continue;
    }

    // Exact HTML snippet replace (current looks like HTML)
    if (!ok && current.includes("<") && html.includes(current.trim())) {
      nextHtml = html.replace(current.trim(), changeTo.trim());
      nextPlain = htmlToPlain(nextHtml);
      ok = true;
      how = "exact_html";
    }

    // Image description → figure
    if (!ok && /\[IMAGE:/i.test(changeTo)) {
      const img = changeTo.match(/\[IMAGE:\s*([^\]]+)\]/i)?.[1]?.trim();
      if (img && !img.toLowerCase().includes("icag")) {
        const block = figureHtml(img);
        if (current && (plain.includes(strip(current).slice(0, 30)) || htmlToPlain(html).includes(strip(current).slice(0, 30)))) {
          const rp = tokenReplace(plain, current, "[figure]");
          const rh =
            tokenReplace(html, current, block) ||
            html.replace(current, block);
          if (rp || rh) {
            nextPlain = rp || htmlToPlain(rh || html);
            nextHtml = rh || block + "\n" + html;
            ok = true;
            how = "image_replace";
          }
        } else if (/replace the delivered description|Embed ICAG/i.test(instr)) {
          // replace first paragraph / start
          nextHtml = block + "\n" + html;
          nextPlain = "[figure]\n" + plain;
          ok = true;
          how = "image_prepend";
        }
      }
    }

    // Whole-field replace for examiner comments / partial quotes
    if (
      !ok &&
      (/replace the field with|Replace the whole passage|omits its opening/i.test(
        instr
      ) ||
        kind === "Current quotes only part of the text")
    ) {
      nextPlain = changeTo.replace(/^\s*\[TABLE\]\s*/i, "").trim();
      nextHtml = toHtml(changeTo);
      ok = true;
      how = "whole_field";
    }

    // Simple colon removals / character swaps when current tokens exist
    if (!ok && current && changeTo && strip(current).length < 220) {
      const rp = tokenReplace(plain, current, changeTo);
      const rh =
        tokenReplace(html, current, toHtml(changeTo)) ||
        tokenReplace(html, current, escapeHtml(changeTo).replace(/\n/g, "<br/>")) ||
        flexReplace(html, current, changeTo);
      if (rp || rh) {
        if (rp) nextPlain = rp;
        if (rh) nextHtml = rh;
        if (rp && !rh) {
          // try line-by-line in html
          const lines = current.split("\n").filter(Boolean);
          const chLines = changeTo.split("\n").filter(Boolean);
          let h = html;
          let worked = true;
          if (lines.length === chLines.length) {
            for (let i = 0; i < lines.length; i++) {
              const r = flexReplace(h, lines[i], chLines[i]);
              if (!r) {
                // try without markdown/colons variants
                const r2 = flexReplace(h, strip(lines[i]), chLines[i]);
                if (!r2) {
                  worked = false;
                  break;
                }
                h = r2;
              } else h = r;
            }
            if (worked) nextHtml = h;
            else nextHtml = toHtml(rp);
          } else nextHtml = toHtml(rp);
        }
        if (!rp && rh) nextPlain = htmlToPlain(rh);
        ok = true;
        how = "token_replace";
      }
    }

    // Character class swaps: GHȻ → GH¢ globally in field when instructed
    if (!ok && /GHȻ|GH¢|cedi/i.test(instr + current + changeTo)) {
      if (/GHȻ/.test(html + plain) && /GH¢/.test(changeTo + instr)) {
        nextHtml = html.replace(/GHȻ/g, "GH¢");
        nextPlain = plain.replace(/GHȻ/g, "GH¢");
        ok = true;
        how = "cedi_swap";
      }
    }

    // Delete repeated Required / delete block
    if (!ok && /^Delete /i.test(instr) && current) {
      const rp = tokenReplace(plain, current, changeTo || "");
      const rh = tokenReplace(html, current, changeTo ? toHtml(changeTo) : "");
      if (rp != null || rh != null) {
        nextPlain = rp != null ? rp : plain;
        nextHtml = rh != null ? rh : toHtml(nextPlain);
        ok = true;
        how = "delete_or_shrink";
      } else if (quotes[0]) {
        // delete quoted phrase occurrence beyond first
        const q = quotes[0];
        const idx1 = plain.indexOf(q);
        const idx2 = idx1 === -1 ? -1 : plain.indexOf(q, idx1 + q.length);
        if (idx2 !== -1) {
          nextPlain = plain.slice(0, idx2) + plain.slice(idx2 + q.length);
          nextHtml = html.replace(new RegExp(escapeReg(q)), (m, off, str) => {
            // keep first only - hack via count
            return m;
          });
          // simpler: replace second Required in html
          let seen = 0;
          nextHtml = html.replace(new RegExp(escapeReg(q), "g"), (m) => {
            seen += 1;
            return seen === 2 ? "" : m;
          });
          ok = true;
          how = "delete_second_quote";
        }
      }
    }

    // Insert label / heading at start
    if (
      !ok &&
      (/Insert the heading|Insert the label|Insert the part label|at the start of the answer|before "/i.test(
        instr
      ) ||
        /Insert the line "\(Total/i.test(instr))
    ) {
      const firstLine = changeTo.split("\n").map((l) => l.trim()).filter(Boolean)[0];
      if (/at the start|Insert the heading|before "/i.test(instr) && firstLine) {
        if (!strip(plain).startsWith(strip(firstLine)) && !html.includes(firstLine)) {
          // If changeTo starts with label + rest of current start, prepend label only
          const anchor = quotes.find((q) => strip(plain + html).includes(strip(q))) || quotes[0];
          if (anchor && /before /i.test(instr)) {
            const label = firstLine.includes(anchor)
              ? firstLine.slice(0, firstLine.indexOf(anchor)).trim()
              : firstLine;
            const rp = insertBefore(plain, anchor, label + "\n");
            const rh = insertBefore(html, anchor, `<p>${escapeHtml(label)}</p>\n`);
            if (rp || rh) {
              nextPlain = rp || plain;
              nextHtml = rh || html;
              ok = true;
              how = "insert_before_anchor";
            }
          } else {
            nextPlain = changeTo.split("\n")[0] + "\n\n" + plain;
            nextHtml = `<p>${escapeHtml(changeTo.split("\n")[0])}</p>\n` + html;
            ok = true;
            how = "prepend";
          }
        }
      }
      if (!ok && /Insert the line|\(Total/i.test(instr)) {
        const marks = [...changeTo.matchAll(/\([^)]*marks?[^)]*\)/gi)].map((m) => m[0]);
        const missing = marks.filter((m) => !plain.includes(m) && !html.includes(m));
        if (missing.length) {
          nextPlain = plain + "\n" + missing.join("\n");
          nextHtml = html + "\n" + missing.map((m) => `<p>${escapeHtml(m)}</p>`).join("\n");
          ok = true;
          how = "append_marks";
        }
      }
    }

    // Insert after X
    if (!ok && /after /i.test(instr) && quotes.length) {
      const marks = [...changeTo.matchAll(/\([^)]*marks?[^)]*\)/gi)].map((m) => m[0]);
      const extras = marks.length ? marks : [changeTo.trim()].filter(Boolean);
      for (const q of quotes) {
        if (!strip(plain + htmlToPlain(html)).includes(strip(q))) continue;
        const addP = "\n" + extras.join("\n");
        const addH = extras.map((m) => `<p>${escapeHtml(m)}</p>`).join("\n");
        const rp = insertAfter(plain, q, addP);
        const rh = insertAfter(html, q, "\n" + addH);
        if (rp || rh) {
          nextPlain = rp || plain + addP;
          nextHtml = rh || html + "\n" + addH;
          ok = true;
          how = "insert_after";
          break;
        }
      }
      // fallback: append marks if instruction mentions marks/end
      if (!ok && marks.length) {
        const missing = marks.filter((m) => !plain.includes(m) && !html.includes(m));
        if (missing.length && /end|after the|Append|Insert the line/i.test(instr)) {
          nextPlain = plain + "\n" + missing.join("\n");
          nextHtml = html + "\n" + missing.map((m) => `<p>${escapeHtml(m)}</p>`).join("\n");
          ok = true;
          how = "append_marks_fallback";
        }
      }
    }

    // Fraction / multiplication sign / stacked fraction simple text fixes
    if (!ok && current && /fraction|Σ|C\/S|multiplication sign/i.test(instr)) {
      const rp = tokenReplace(plain, current, changeTo) || flexReplace(plain, strip(current), changeTo);
      if (rp) {
        nextPlain = rp;
        const rh = tokenReplace(html, current, changeTo) || flexReplace(html, strip(current), changeTo);
        nextHtml = rh || html.replace(strip(current), changeTo);
        if (!rh && nextHtml === html) nextHtml = toHtml(rp);
        ok = true;
        how = "formula_fix";
      }
    }

    // Move sentence out of bullet
    if (!ok && /Move the sentence|out of the last bullet/i.test(instr) && current && changeTo) {
      const rp = tokenReplace(plain, current, changeTo);
      if (rp) {
        nextPlain = rp;
        nextHtml = toHtml(rp);
        ok = true;
        how = "move_sentence";
      }
    }

    // Sub-label a) → a.
    if (!ok && current && changeTo && current.length < 120 && changeTo.length < 120) {
      const rp = flexReplace(plain, current, changeTo) || flexReplace(plain, strip(current), strip(changeTo));
      const rh = flexReplace(html, current, changeTo) || flexReplace(html, strip(current), strip(changeTo));
      if (rp || rh) {
        nextPlain = rp || plain;
        nextHtml = rh || html;
        if (rp && !rh) nextHtml = html.includes(current) ? html.replace(current, changeTo) : toHtml(rp);
        ok = true;
        how = "small_swap";
      }
    }

    // Table cell / rowspan style instructions that only need appending empty row
    if (!ok && /Add a fourth empty row|four empty rows/i.test(instr)) {
      if (/<table/i.test(html)) {
        if ((html.match(/<tr>/gi) || []).length < 5) {
          nextHtml = html.replace(/<\/table>/i, "<tr><td></td><td></td><td></td><td></td></tr>\n</table>");
          nextPlain = htmlToPlain(nextHtml);
          ok = true;
          how = "add_table_row";
        }
      }
    }

    // Restore c) label between sentences
    if (!ok && /Restore ICAG's stray label|Insert the heading "Five grounds/i.test(instr)) {
      if (current) {
        const rp = tokenReplace(plain, current, changeTo);
        if (rp) {
          nextPlain = rp;
          nextHtml = toHtml(rp);
          ok = true;
          how = "restore_label";
        }
      } else if (/Five grounds/.test(changeTo) && !plain.includes("Five grounds")) {
        nextPlain = changeTo.split("\n")[0] + "\n" + plain;
        nextHtml = `<p>${escapeHtml(changeTo.split("\n")[0])}</p>\n` + html;
        ok = true;
        how = "heading_prepend";
      }
    }

    // b) / i) labels before names
    if (!ok && /Insert the label "b\)"|Insert the label "i\)"/i.test(instr) && changeTo) {
      if (!/^b\)/i.test(strip(plain)) && changeTo.includes("b)")) {
        nextPlain = changeTo;
        // keep rest if changeTo is only labels + existing start
        if (changeTo.length < plain.length) {
          // use changeTo as new start replacing matching head
          const rp = tokenReplace(plain, current || plain.slice(0, 80), changeTo);
          nextPlain = rp || changeTo + "\n" + plain;
        }
        nextHtml = toHtml(nextPlain);
        ok = true;
        how = "part_labels";
      }
    }

    // Last resort for Formatted copy with marks append
    if (!ok && /Formatted copy/i.test(kind) && /\(Total/i.test(changeTo)) {
      const totals = [...changeTo.matchAll(/\([^)]*Total[^)]*marks?[^)]*\)|\(Total=[^)]+\)/gi)].map((m) => m[0]);
      const missing = totals.filter((t) => !plain.includes(t) && !html.includes(t));
      if (missing.length) {
        nextPlain = plain + "\n" + missing.join("\n");
        nextHtml = html + "\n" + missing.map((m) => `<p><strong>${escapeHtml(m.replace(/\*\*/g, ""))}</strong></p>`).join("\n");
        ok = true;
        how = "total_marks";
      }
    }

    if (!ok) {
      left.push({
        ref: s.ref,
        field: s.field || row.field,
        itemId,
        kind,
        reason: "unresolved",
        instr: instr.slice(0, 120),
      });
      continue;
    }

    if (!dry) {
      await items.updateOne(
        { _id: item._id },
        {
          $set: {
            [map.plain]: nextPlain || htmlToPlain(nextHtml),
            [map.html]: nextHtml,
            updatedAt: new Date(),
          },
        }
      );
    }
    applied++;
    appliedRefs.push(`${s.ref}:${how}`);
  }

  fs.writeFileSync(path.join(PACK, "pass5_still.json"), JSON.stringify(left, null, 2));
  fs.writeFileSync(
    path.join(PACK, "pass5_applied.json"),
    JSON.stringify(appliedRefs, null, 2)
  );

  const kinds = left.reduce((a: Record<string, number>, x) => {
    a[x.kind || "?"] = (a[x.kind || "?"] || 0) + 1;
    return a;
  }, {});

  console.log(
    JSON.stringify(
      {
        dry,
        input: remainIn.length,
        applied,
        left: left.length,
        leftKinds: kinds,
        sampleApplied: appliedRefs.slice(0, 30),
        sampleLeft: left.slice(0, 15),
      },
      null,
      2
    )
  );
  await mongoose.disconnect();
}

function escapeReg(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function insertBefore(text: string, anchor: string, insert: string): string | null {
  const re = new RegExp(
    strip(anchor)
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+"),
    "i"
  );
  const m = re.exec(text);
  if (!m || m.index == null) {
    const idx = text.indexOf(anchor);
    if (idx === -1) return null;
    return text.slice(0, idx) + insert + text.slice(idx);
  }
  return text.slice(0, m.index) + insert + text.slice(m.index);
}

function insertAfter(text: string, anchor: string, insert: string): string | null {
  const re = new RegExp(
    strip(anchor)
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+"),
    "i"
  );
  const m = re.exec(text);
  if (!m || m.index == null) {
    const idx = text.indexOf(anchor);
    if (idx === -1) return null;
    return text.slice(0, idx + anchor.length) + insert + text.slice(idx + anchor.length);
  }
  return text.slice(0, m.index + m[0].length) + insert + text.slice(m.index + m[0].length);
}

main().catch(async (e) => {
  console.error(e);
  try {
    await mongoose.disconnect();
  } catch {}
  process.exit(1);
});
