/**
 * Pass 3: aggressive recovery using instruction anchors + normalized needles.
 */
import * as fs from "fs";
import * as path from "path";
import * as dotenv from "dotenv";
import mongoose from "mongoose";

dotenv.config();

const PACK = path.resolve(process.cwd(), "../developer_file/_apply_pack");

function loadJson<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(PACK, name), "utf8")) as T;
}

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function contentToHtml(raw: string): string {
  const text = String(raw || "").replace(/\r\n/g, "\n").trim();
  if (!text) return "";
  return text
    .split(/\n{2,}/)
    .map((p) => {
      const lines = p.split("\n").map((l) => {
        let s = escapeHtml(l);
        s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
        return s;
      });
      return `<p>${lines.join("<br/>")}</p>`;
    })
    .join("\n");
}

function htmlToPlain(html: string): string {
  return String(html || "")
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

function stripMd(s: string): string {
  return String(s || "")
    .replace(/\*\*/g, "")
    .replace(/\^?\((th|st|nd|rd)\)/gi, "$1")
    .replace(/\^(th|st|nd|rd)/gi, "$1")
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
  if (f.startsWith("answerNotes")) return { plain: "answerNotes", html: "answerNotesHtml" };
  if (f.startsWith("answer")) return { plain: "answer", html: "answerHtml" };
  return null;
}

function insertAround(
  text: string,
  anchor: string,
  insert: string,
  where: "before" | "after"
): string | null {
  const a = stripMd(anchor);
  if (!a || a.length < 3) return null;
  // find in original using flexible whitespace
  const re = new RegExp(
    a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"),
    "i"
  );
  const m = re.exec(text);
  if (!m || m.index == null) return null;
  if (where === "before") {
    return text.slice(0, m.index) + insert + text.slice(m.index);
  }
  return text.slice(0, m.index + m[0].length) + insert + text.slice(m.index + m[0].length);
}

async function main() {
  const dry = process.argv.includes("--dry");
  const still = loadJson<Array<{ ref: string; field: string; itemId: string }>>(
    "pass2_still.json"
  );
  const changes = loadJson<any[]>("changes.json");
  const byRef = new Map(changes.map((c) => [c.ref, c]));

  await mongoose.connect(process.env.DB_URL!);
  const items = mongoose.connection.db!.collection("pastquestionitems");

  let applied = 0;
  let failed = 0;
  const left: any[] = [];

  // Also try all changes again with better normalization (idempotent)
  const queue = still.length
    ? still
    : changes
        .filter((c) => /^[0-9a-f]{24}$/i.test(String(c.itemId || "")))
        .map((c) => ({ ref: c.ref, field: c.field, itemId: c.itemId }));

  for (const s of queue) {
    const row = byRef.get(s.ref);
    if (!row) continue;
    const map = fieldMap(s.field || row.field);
    if (!map) continue;
    const item = await items.findOne({ _id: new mongoose.Types.ObjectId(s.itemId) });
    if (!item) continue;

    let html = String((item as any)[map.html] || "");
    let plain = String((item as any)[map.plain] || "");
    const current = String(row.current || "");
    const changeTo = String(row.changeTo || "");
    const instr = String(row.instruction || "");
    if (!changeTo) continue;

    // already has result?
    if (stripMd(plain).includes(stripMd(changeTo).slice(0, 60)) && stripMd(changeTo).length > 20) {
      continue;
    }

    let nextHtml = html;
    let nextPlain = plain;
    let ok = false;

    const curNorm = stripMd(current);
    const plainNorm = stripMd(plain);
    const htmlPlain = htmlToPlain(html);
    const htmlPlainNorm = stripMd(htmlPlain);

    // 1) Whole-field replace when current covers most of a short field
    if (
      current &&
      plain.length > 0 &&
      plain.length < 2500 &&
      curNorm.length >= Math.min(40, plainNorm.length * 0.5) &&
      (plainNorm.includes(curNorm.slice(0, Math.min(40, curNorm.length))) ||
        htmlPlainNorm.includes(curNorm.slice(0, Math.min(40, curNorm.length))) ||
        // significant token overlap
        curNorm
          .split(" ")
          .filter((w) => w.length > 4)
          .slice(0, 6)
          .filter((w) => plainNorm.includes(w)).length >= 3)
    ) {
      // If changeTo is much longer replacement of the extract, replace matched region or whole field if field is mostly the extract
      if (plainNorm.length <= curNorm.length * 1.35) {
        nextPlain = changeTo;
        nextHtml = contentToHtml(changeTo);
        ok = true;
      }
    }

    // 2) Instruction: insert LABEL before heading "X"
    if (!ok) {
      const before = instr.match(
        /before (?:the heading |the words |the label |heading )?["“]([^"”]+)["”]/i
      );
      const after = instr.match(
        /after (?:the (?:heading|words|label|line|row|table|last line|requirement) )?["“]?([^"”.\n]+)["”]?/i
      );
      const startLabel = instr.match(
        /Insert(?: the)?(?: label| mark line| part label)?\s+["“]([^"”]+)["”]/i
      );
      const appendMarks = changeTo.match(/(\(\d+\s*marks?\)|\(Total:\s*\d+\s*marks?\))/gi);

      if (/at the start|before the heading|before the/i.test(instr) && before) {
        const insertText = startLabel
          ? startLabel[1] + "\n\n"
          : changeTo.endsWith(before[1])
            ? changeTo.slice(0, changeTo.length - before[1].length)
            : changeTo.split(before[1])[0] || changeTo;
        const p = insertAround(plain || htmlPlain, before[1], insertText.trim() + "\n\n", "before");
        const h = insertAround(html, before[1], `<p>${escapeHtml(insertText.trim())}</p>\n`, "before");
        if (p) {
          nextPlain = p;
          nextHtml = h || contentToHtml(p);
          ok = true;
        }
      } else if (/at the end|after the|Append/i.test(instr) && (after || appendMarks)) {
        // Prefer appending trailing marks from changeTo onto end of field / after anchor
        const marksBlock = appendMarks ? "\n" + appendMarks.join("\n") : "\n" + changeTo;
        if (after && after[1] && stripMd(after[1]).length > 5) {
          const p = insertAround(plain || htmlPlain, after[1], marksBlock, "after");
          const h = insertAround(html, after[1], marksBlock.split("\n").filter(Boolean).map((l) => `<p>${escapeHtml(l)}</p>`).join("\n"), "after");
          if (p) {
            nextPlain = p;
            nextHtml = h || html + marksBlock.split("\n").filter(Boolean).map((l) => `<p>${escapeHtml(l)}</p>`).join("\n");
            ok = true;
          }
        }
        if (!ok && appendMarks && !stripMd(plain + htmlPlain).includes(stripMd(appendMarks[0]))) {
          nextPlain = (plain || htmlPlain) + "\n" + appendMarks.join("\n");
          nextHtml =
            html +
            "\n" +
            appendMarks.map((m) => `<p>${escapeHtml(m)}</p>`).join("\n");
          ok = true;
        }
      }
    }

    // 3) Normalized substring replace
    if (!ok && current && curNorm.length >= 8) {
      const tokens = curNorm.split(" ").filter((w) => w.length > 3).slice(0, 8);
      if (tokens.length && tokens.every((t) => plainNorm.includes(t) || htmlPlainNorm.includes(t))) {
        // replace first token sequence loosely in plain
        const re = new RegExp(
          tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"),
          "i"
        );
        if (re.test(plain)) {
          nextPlain = plain.replace(re, changeTo);
          if (re.test(html)) nextHtml = html.replace(re, contentToHtml(changeTo));
          else if (!/<table|<tr|<ul/i.test(html)) nextHtml = contentToHtml(nextPlain);
          else nextHtml = html + "\n" + contentToHtml(changeTo);
          ok = true;
        } else if (re.test(htmlPlain)) {
          nextPlain = htmlPlain.replace(re, changeTo);
          nextHtml = contentToHtml(nextPlain);
          ok = true;
        }
      }
    }

    // 4) Superscript flattening: replace 30th variants
    if (!ok && /30\^\(th\)|superscript|flat with no superscript/i.test(instr + current)) {
      const variants = [
        /30\^\(th\)/g,
        /30<sup>\s*th\s*<\/sup>/gi,
        /30\s*<sup>th<\/sup>/gi,
        /30\s*th/g,
      ];
      let changed = false;
      let h = html;
      let p = plain;
      for (const v of variants) {
        if (v.test(h)) {
          h = h.replace(v, "30th");
          changed = true;
        }
        if (v.test(p)) {
          p = p.replace(v, "30th");
          changed = true;
        }
      }
      if (changed) {
        nextHtml = h;
        nextPlain = p;
        ok = true;
      }
    }

    if (!ok) {
      failed++;
      if (left.length < 500) left.push(s);
      continue;
    }

    if (!dry) {
      await items.updateOne(
        { _id: item._id },
        {
          $set: {
            [map.html]: nextHtml,
            [map.plain]: nextPlain || htmlToPlain(nextHtml),
            updatedAt: new Date(),
          },
        }
      );
    }
    applied++;
  }

  // missing_item shared tax rates / conclusions → append to paper background when paperId known via changes
  let paperExtras = 0;
  const papers = mongoose.connection.db!.collection("pastquestionpapers");
  for (const row of changes) {
    if (row.field !== "missing_item") continue;
    const changeTo = String(row.changeTo || "");
    if (!changeTo) continue;
    // find paper id from todo paper name is hard; use Changes paperId
    const paperId = row.paperId;
    if (!/^[0-9a-f]{24}$/i.test(String(paperId || ""))) continue;
    // only auto-apply tax rate tables / formulae-like shared material
    if (!/TAX RATE|Applicable Tax|CONCLUSION|RECOMMENDATION|Exhibit|\[TABLE\]/i.test(changeTo)) {
      continue;
    }
    const paper = await papers.findOne({ _id: new mongoose.Types.ObjectId(paperId) });
    if (!paper) continue;
    const marker = stripMd(changeTo).slice(0, 40);
    const bg = String(paper.backgroundHtml || "");
    if (marker && stripMd(bg).includes(marker)) continue;
    const html = contentToHtml(changeTo);
    if (!dry) {
      await papers.updateOne(
        { _id: paper._id },
        {
          $set: {
            backgroundHtml: (bg ? bg + "\n" : "") + html,
            backgroundText:
              (paper.backgroundText ? paper.backgroundText + "\n\n" : "") + changeTo,
            hasBackground: true,
            updatedAt: new Date(),
          },
        }
      );
    }
    paperExtras++;
  }

  fs.writeFileSync(path.join(PACK, "pass3_still.json"), JSON.stringify(left, null, 2));
  console.log(JSON.stringify({ dry, applied, failed, paperExtras, left: left.length }, null, 2));
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await mongoose.disconnect();
  } catch {}
  process.exit(1);
});
