/**
 * 1) Remove S3 figure images that are table scans already represented as HTML <table>.
 * 2) Reposition remaining figures using Diagrams-sheet "where" hints so order matches the PDF.
 *
 * Usage: npx tsx src/scripts/fixPastQuestionFigures.ts
 */
import * as fs from "fs";
import * as path from "path";
import * as dotenv from "dotenv";
import mongoose from "mongoose";

dotenv.config();

const PACK = path.resolve(process.cwd(), "../developer_file/_apply_pack");
const BASE_URL = (
  process.env.LESSON_FILES_BASE_URL ||
  "https://mslbucketmain.s3.us-east-1.amazonaws.com/"
).replace(/\/$/, "");

type DiagramRow = {
  ref: string;
  paperId?: string;
  itemId?: string;
  field?: string;
  kind?: string;
  verdict?: string;
  where?: string;
  content?: string;
  imageFile?: string;
  page?: number | string;
  note?: string;
};

function loadJson<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(PACK, name), "utf8")) as T;
}

function basename(file: string): string {
  return path.basename(String(file || "").replace(/^images\//, ""));
}

function imageFileFromRow(d: DiagramRow): string {
  const fromField = d.imageFile ? basename(d.imageFile) : "";
  if (fromField) return fromField;
  const m = String(d.content || "").match(/\[IMAGE:\s*([^\]]+)\]/i);
  return m ? basename(m[1]) : "";
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function htmlToPlainLite(html: string): string {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d|figure|figcaption|table)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function figureBlockForFile(html: string, file: string): string | null {
  const re = new RegExp(
    `<figure\\b[^>]*>[\\s\\S]*?${escapeRegExp(file)}[\\s\\S]*?<\\/figure>`,
    "i"
  );
  const m = String(html || "").match(re);
  return m ? m[0] : null;
}

function stripFigureForFile(html: string, file: string): string {
  const re = new RegExp(
    `\\s*<figure\\b[^>]*>[\\s\\S]*?${escapeRegExp(file)}[\\s\\S]*?<\\/figure>\\s*`,
    "gi"
  );
  return String(html || "")
    .replace(re, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripPlainFigureMarker(plain: string): string {
  return String(plain || "")
    .replace(/\[figure\]/gi, "")
    .replace(/\[IMAGE:\s*[^\]]+\]/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function shouldRemoveTableImage(d: DiagramRow): boolean {
  if (!/table/i.test(String(d.kind || ""))) return false;
  const content = String(d.content || "");
  const note = String(d.note || "");
  const imageOnly =
    /^\s*\[IMAGE:/i.test(content.trim()) && !/\[TABLE\]/i.test(content);
  if (imageOnly) return false;
  if (/faithful copy|would lose that layout|bullet lists and several paragraphs/i.test(note)) {
    return false;
  }
  // Text table already provided (or HTML table exists) — image was reference only.
  if (/\[TABLE\]/i.test(content)) return true;
  if (/image supplied for reference|text table given/i.test(note)) return true;
  return /table_image/i.test(String(d.kind || ""));
}

function extractAnchorPhrase(where: string): string | null {
  const w = String(where || "");
  const patterns = [
    /after the words\s+["“](.+?)["”]/i,
    /after the statement[^.]*["“](.+?)["”]/i,
    /straight after[^.]*["“](.+?)["”]/i,
    /under the heading\s+["“]?([^"”'.]+)["”']?/i,
    /before (?:the )?(?:words|heading)\s+["“](.+?)["”]/i,
  ];
  for (const re of patterns) {
    const m = w.match(re);
    if (m?.[1]) return m[1].trim();
  }
  return null;
}

function findInsertIndex(html: string, where: string, page?: number | string): number {
  const anchor = extractAnchorPhrase(where);
  if (anchor) {
    // Prefer exact phrase, then shortened prefixes for long quotes.
    const candidates = [
      anchor,
      anchor.slice(0, 80),
      anchor.slice(0, 48),
      anchor.split(/\s+/).slice(0, 8).join(" "),
    ].filter((c) => c && c.length >= 8);

    for (const phrase of candidates) {
      const idx = html.indexOf(phrase);
      if (idx === -1) {
        // try stripped tags version mapping is hard; try entity-normalized
        const loose = html.replace(/&[a-z]+;/gi, " ");
        const idx2 = loose.indexOf(phrase);
        if (idx2 === -1) continue;
      }
      const at = html.indexOf(phrase);
      if (at === -1) continue;
      // insert after the containing block end
      const afterP = html.indexOf("</p>", at);
      const afterLi = html.indexOf("</li>", at);
      const afterTd = html.indexOf("</td>", at);
      const afterTr = html.indexOf("</tr>", at);
      const ends = [afterP, afterLi, afterTd, afterTr]
        .filter((n) => n >= 0)
        .map((n) => n + (html.startsWith("</", n) ? 0 : 0));
      // compute true end positions
      const endPos = [
        afterP >= 0 ? afterP + 4 : -1,
        afterLi >= 0 ? afterLi + 5 : -1,
        afterTd >= 0 ? afterTd + 5 : -1,
        afterTr >= 0 ? afterTr + 5 : -1,
      ]
        .filter((n) => n > at)
        .sort((a, b) => a - b)[0];
      if (endPos) return endPos;
      return at + phrase.length;
    }
  }

  if (/under the heading/i.test(where)) {
    const m = where.match(/under the heading\s+["“]?([^"”'.]+)["”']?/i);
    if (m?.[1]) {
      const heading = m[1].trim();
      const at = html.search(new RegExp(escapeRegExp(heading), "i"));
      if (at >= 0) {
        const after = html.indexOf("</p>", at);
        if (after >= 0) return after + 4;
        const afterH = html.indexOf("</h4>", at);
        if (afterH >= 0) return afterH + 5;
        return at + heading.length;
      }
    }
  }

  if (/before ['"]?QUESTION ONE|before Question One/i.test(where)) {
    const at = html.search(/QUESTION\s+ONE|Question\s+One|<strong>\s*1\b/i);
    if (at >= 0) return at;
  }

  if (/at the end/i.test(where)) {
    return html.length;
  }

  // Early pages: after first paragraph of article; later: before </article> or end
  const open = html.match(/<article[^>]*>/i);
  const start = open ? (open.index || 0) + open[0].length : 0;
  const pClose = html.indexOf("</p>", start);
  if (pClose !== -1 && Number(page || 99) <= 6) return pClose + 4;
  const articleClose = html.lastIndexOf("</article>");
  if (articleClose > 0) return articleClose;
  return html.length;
}

function insertAt(html: string, index: number, block: string): string {
  const before = html.slice(0, index).replace(/\s*$/, "");
  const after = html.slice(index).replace(/^\s*/, "");
  return `${before}\n${block}\n${after}`.replace(/\n{3,}/g, "\n\n");
}

function fieldKeys(field: string): { html: string; plain: string; scope: "paper" | "item" } {
  const f = String(field || "").toLowerCase();
  if (f.includes("background")) {
    return { html: "backgroundHtml", plain: "backgroundText", scope: "paper" };
  }
  if (f.includes("notes")) return { html: "answerNotesHtml", plain: "answerNotes", scope: "item" };
  if (f.startsWith("answer")) return { html: "answerHtml", plain: "answer", scope: "item" };
  return { html: "questionHtml", plain: "question", scope: "item" };
}

function prefersPaper(d: DiagramRow): boolean {
  const field = String(d.field || "");
  const where = String(d.where || "");
  return (
    field.includes("background") ||
    /case study material|paper'?s? (case study )?background|paper-level background|shared by the whole case|no case study material/i.test(
      where
    )
  );
}

async function main() {
  const dry = process.argv.includes("--dry");
  await mongoose.connect(process.env.DB_URL as string);
  const db = mongoose.connection.db!;
  const papers = db.collection("pastquestionpapers");
  const items = db.collection("pastquestionitems");
  const diagrams = loadJson<DiagramRow[]>("diagrams.json");

  const stats = {
    removed: 0,
    removeSkipped: 0,
    repositioned: 0,
    repositionSkipped: 0,
    touchedPapers: 0,
    touchedItems: 0,
  };
  const log: Array<Record<string, unknown>> = [];

  // ---------- Pass 1: remove duplicate table images ----------
  for (const d of diagrams) {
    if (!shouldRemoveTableImage(d)) continue;
    const file = imageFileFromRow(d);
    if (!file) {
      stats.removeSkipped++;
      continue;
    }

    let removedHere = false;

    if (d.paperId && /^[0-9a-f]{24}$/i.test(d.paperId)) {
      const paper = await papers.findOne({
        _id: new mongoose.Types.ObjectId(d.paperId),
      });
      if (paper && String(paper.backgroundHtml || "").includes(file)) {
        const html = String(paper.backgroundHtml || "");
        // Only remove when an HTML table is already present nearby / in the field.
        if (/<table[\s>]/i.test(html) || /\[TABLE\]/i.test(String(d.content || ""))) {
          const next = stripFigureForFile(html, file);
          if (next !== html && !dry) {
            await papers.updateOne(
              { _id: paper._id },
              {
                $set: {
                  backgroundHtml: next,
                  backgroundText: stripPlainFigureMarker(htmlToPlainLite(next)),
                  updatedAt: new Date(),
                },
              }
            );
            stats.touchedPapers++;
          }
          removedHere = next !== html;
        }
      }
    }

    // Search item fields (mapped + same paper)
    const candidateIds = new Set<string>();
    if (d.itemId && /^[0-9a-f]{24}$/i.test(d.itemId)) candidateIds.add(d.itemId);
    if (d.paperId && /^[0-9a-f]{24}$/i.test(d.paperId)) {
      const hits = await items
        .find({
          paperId: new mongoose.Types.ObjectId(d.paperId),
          $or: [
            { questionHtml: new RegExp(escapeRegExp(file), "i") },
            { answerHtml: new RegExp(escapeRegExp(file), "i") },
            { answerNotesHtml: new RegExp(escapeRegExp(file), "i") },
          ],
        })
        .project({ _id: 1 })
        .toArray();
      for (const h of hits) candidateIds.add(String(h._id));
    }

    for (const id of candidateIds) {
      const item = await items.findOne({ _id: new mongoose.Types.ObjectId(id) });
      if (!item) continue;
      const set: Record<string, unknown> = { updatedAt: new Date() };
      let changed = false;
      for (const [htmlKey, plainKey] of [
        ["questionHtml", "question"],
        ["answerHtml", "answer"],
        ["answerNotesHtml", "answerNotes"],
      ] as const) {
        const html = String((item as any)[htmlKey] || "");
        if (!html.includes(file)) continue;
        if (!/<table[\s>]/i.test(html) && !/\[TABLE\]/i.test(String(d.content || ""))) continue;
        const next = stripFigureForFile(html, file);
        if (next === html) continue;
        set[htmlKey] = next;
        set[plainKey] = stripPlainFigureMarker(htmlToPlainLite(next));
        changed = true;
        removedHere = true;
      }
      if (changed && !dry) {
        await items.updateOne({ _id: item._id }, { $set: set });
        stats.touchedItems++;
      }
    }

    if (removedHere) {
      stats.removed++;
      log.push({ action: "remove", ref: d.ref, file, kind: d.kind });
    } else {
      stats.removeSkipped++;
    }
  }

  // ---------- Pass 2: reposition remaining (non-removed) figures ----------
  for (const d of diagrams) {
    if (shouldRemoveTableImage(d)) continue;
    const file = imageFileFromRow(d);
    if (!file) {
      stats.repositionSkipped++;
      continue;
    }

    const blockTemplate = `<figure><img src="${BASE_URL}/past-questions/figures/${file}" alt="Exhibit${
      d.page ? ` (p.${d.page})` : ""
    }" style="max-width:100%;height:auto"/><figcaption>Exhibit${
      d.page ? ` (p.${d.page})` : ""
    }</figcaption></figure>`;

    const usePaper = prefersPaper(d) && d.paperId && /^[0-9a-f]{24}$/i.test(d.paperId);

    if (usePaper) {
      const paper = await papers.findOne({
        _id: new mongoose.Types.ObjectId(d.paperId),
      });
      if (!paper) {
        stats.repositionSkipped++;
        continue;
      }
      let html = String(paper.backgroundHtml || "");
      const existing = figureBlockForFile(html, file);
      if (!existing && !html.includes(file)) {
        // figure missing — insert fresh
        const idx = findInsertIndex(html, String(d.where || ""), d.page);
        const next = insertAt(html, idx, blockTemplate);
        if (!dry) {
          await papers.updateOne(
            { _id: paper._id },
            {
              $set: {
                backgroundHtml: next,
                backgroundText: stripPlainFigureMarker(htmlToPlainLite(next)),
                hasBackground: true,
                updatedAt: new Date(),
              },
            }
          );
          stats.touchedPapers++;
        }
        stats.repositioned++;
        log.push({ action: "insert_paper", ref: d.ref, file, page: d.page });
        continue;
      }

      const block = existing || blockTemplate;
      const without = stripFigureForFile(html, file);
      const idx = findInsertIndex(without, String(d.where || ""), d.page);
      const next = insertAt(without, idx, block);
      if (next.replace(/\s+/g, "") === html.replace(/\s+/g, "")) {
        stats.repositionSkipped++;
        continue;
      }
      if (!dry) {
        await papers.updateOne(
          { _id: paper._id },
          {
            $set: {
              backgroundHtml: next,
              backgroundText: stripPlainFigureMarker(htmlToPlainLite(next)),
              updatedAt: new Date(),
            },
          }
        );
        stats.touchedPapers++;
      }
      stats.repositioned++;
      log.push({ action: "move_paper", ref: d.ref, file, page: d.page });
      continue;
    }

    // Item-level
    if (!d.itemId || !/^[0-9a-f]{24}$/i.test(d.itemId)) {
      stats.repositionSkipped++;
      continue;
    }
    const item = await items.findOne({ _id: new mongoose.Types.ObjectId(d.itemId) });
    if (!item) {
      stats.repositionSkipped++;
      continue;
    }

    const keys = fieldKeys(String(d.field || "question"));
    // Figure may have been stored on a different field — find it.
    let htmlKey = keys.html;
    let plainKey = keys.plain;
    let html = String((item as any)[htmlKey] || "");
    if (!html.includes(file)) {
      for (const [hk, pk] of [
        ["questionHtml", "question"],
        ["answerHtml", "answer"],
        ["answerNotesHtml", "answerNotes"],
      ] as const) {
        if (String((item as any)[hk] || "").includes(file)) {
          htmlKey = hk;
          plainKey = pk;
          html = String((item as any)[hk] || "");
          break;
        }
      }
    }

    const existing = figureBlockForFile(html, file);
    if (!existing && !html.includes(file)) {
      // Missing: insert into the intended field
      html = String((item as any)[keys.html] || "");
      htmlKey = keys.html;
      plainKey = keys.plain;
      const idx = findInsertIndex(html, String(d.where || ""), d.page);
      const next = insertAt(html, idx, blockTemplate);
      if (!dry) {
        await items.updateOne(
          { _id: item._id },
          {
            $set: {
              [htmlKey]: next,
              [plainKey]: stripPlainFigureMarker(htmlToPlainLite(next)),
              updatedAt: new Date(),
            },
          }
        );
        stats.touchedItems++;
      }
      stats.repositioned++;
      log.push({ action: "insert_item", ref: d.ref, file, field: htmlKey });
      continue;
    }

    const block = existing || blockTemplate;
    const without = stripFigureForFile(html, file);
    const idx = findInsertIndex(without, String(d.where || ""), d.page);
    const next = insertAt(without, idx, block);
    if (next.replace(/\s+/g, "") === html.replace(/\s+/g, "")) {
      stats.repositionSkipped++;
      continue;
    }
    if (!dry) {
      await items.updateOne(
        { _id: item._id },
        {
          $set: {
            [htmlKey]: next,
            [plainKey]: stripPlainFigureMarker(htmlToPlainLite(next)),
            updatedAt: new Date(),
          },
        }
      );
      stats.touchedItems++;
    }
    stats.repositioned++;
    log.push({ action: "move_item", ref: d.ref, file, field: htmlKey, page: d.page });
  }

  // ---------- Pass 3: within each background, sort remaining figures by page number from filename _pN_ ----------
  const papersWithFigs = await papers
    .find({ backgroundHtml: /past-questions\/figures\//i })
    .project({ backgroundHtml: 1 })
    .toArray();
  for (const paper of papersWithFigs) {
    let html = String(paper.backgroundHtml || "");
    const figures: Array<{ file: string; page: number; block: string; index: number }> = [];
    const re = /<figure\b[^>]*>[\s\S]*?past-questions\/figures\/([^"'>\s]+)[\s\S]*?<\/figure>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html))) {
      const file = m[1];
      const pageMatch = file.match(/_p(\d+)_/i);
      figures.push({
        file,
        page: pageMatch ? Number(pageMatch[1]) : 999,
        block: m[0],
        index: m.index,
      });
    }
    if (figures.length < 2) continue;
    const pages = figures.map((f) => f.page);
    const sorted = [...pages].sort((a, b) => a - b);
    const alreadyOrdered = pages.every((p, i) => p === sorted[i]);
    if (alreadyOrdered) continue;

    // Remove all figures then re-insert in page order at their relative document slots.
    let stripped = html;
    for (const f of figures) stripped = stripFigureForFile(stripped, f.file);
    const ordered = [...figures].sort((a, b) => a.page - b.page || a.index - b.index);

    // Place early-page figures after successive paragraphs; keep relative reading order.
    let next = stripped;
    let cursor = 0;
    const open = next.match(/<article[^>]*>/i);
    cursor = open ? (open.index || 0) + open[0].length : 0;
    for (const f of ordered) {
      // advance to next </p> after cursor for each figure
      const pClose = next.indexOf("</p>", cursor);
      const insertAtPos = pClose >= 0 ? pClose + 4 : next.length;
      next = insertAt(next, insertAtPos, f.block);
      cursor = insertAtPos + f.block.length + 2;
    }
    if (next.replace(/\s+/g, "") === html.replace(/\s+/g, "")) continue;
    if (!dry) {
      await papers.updateOne(
        { _id: paper._id },
        {
          $set: {
            backgroundHtml: next,
            backgroundText: stripPlainFigureMarker(htmlToPlainLite(next)),
            updatedAt: new Date(),
          },
        }
      );
      stats.touchedPapers++;
    }
    log.push({
      action: "sort_background",
      paperId: String(paper._id),
      pages: ordered.map((f) => f.page),
    });
  }

  const outPath = path.join(PACK, "fix_figures_log.json");
  fs.writeFileSync(outPath, JSON.stringify({ stats, dry, log }, null, 2));
  console.log(JSON.stringify({ stats, dry, logCount: log.length, outPath }, null, 2));

  // verify no removed table files remain when HTML table present
  let remainDup = 0;
  for (const d of diagrams) {
    if (!shouldRemoveTableImage(d)) continue;
    const file = imageFileFromRow(d);
    if (!file) continue;
    const pCount = await papers.countDocuments({
      backgroundHtml: new RegExp(escapeRegExp(file), "i"),
    });
    const iCount = await items.countDocuments({
      $or: [
        { questionHtml: new RegExp(escapeRegExp(file), "i") },
        { answerHtml: new RegExp(escapeRegExp(file), "i") },
        { answerNotesHtml: new RegExp(escapeRegExp(file), "i") },
      ],
    });
    if (pCount + iCount > 0) remainDup++;
  }
  console.log({ remainDuplicateTableImages: remainDup });

  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
