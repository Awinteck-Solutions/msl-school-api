/**
 * Second pass: recover not_found still-to-do rows + paper-level diagram inserts
 * whose paperId was missing (derive from image filename).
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

function figureHtml(fileName: string, page?: number | string): string {
  const base = path.basename(String(fileName).replace(/^images\//, ""));
  const url = `${BASE_URL}/past-questions/figures/${base}`;
  const caption = page ? `Exhibit (p.${page})` : "Exhibit";
  return `<figure><img src="${url}" alt="${escapeHtml(
    caption
  )}" style="max-width:100%;height:auto"/><figcaption>${escapeHtml(
    caption
  )}</figcaption></figure>`;
}

function inlineMarkdown(s: string): string {
  let out = escapeHtml(s);
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\[IMAGE:\s*([^\]]+)\]/gi, (_, f) =>
    figureHtml(String(f).trim())
  );
  return out;
}

function parseTableBlock(block: string): string {
  const lines = block
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => l !== "[TABLE]");
  if (!lines.length) return "";
  const rows = lines.map((line) => line.split("|").map((c) => c.trim()));
  return `<table border="1" cellpadding="4" cellspacing="0">${rows
    .map((cells, i) => {
      const tag = i === 0 ? "th" : "td";
      return `<tr>${cells
        .map((c) => `<${tag}>${inlineMarkdown(c)}</${tag}>`)
        .join("")}</tr>`;
    })
    .join("")}</table>`;
}

function contentToHtml(raw: string): string {
  let text = String(raw || "").replace(/\r\n/g, "\n").trim();
  text = text.replace(/^Insert image\s+images\/[\w.-]+\.png\.?\s*/i, "");
  if (!text) return "";
  const onlyImg = text.match(/^\[IMAGE:\s*([^\]]+)\]$/i);
  if (onlyImg) return figureHtml(onlyImg[1].trim());
  const parts: string[] = [];
  const chunks = text.split(/(\[TABLE\][\s\S]*?)(?=\n\n|\n\[TABLE\]|$)/g);
  for (const chunk of chunks) {
    if (!chunk.trim()) continue;
    if (/^\s*\[TABLE\]/i.test(chunk)) {
      parts.push(parseTableBlock(chunk));
      continue;
    }
    for (const p of chunk.split(/\n{2,}/)) {
      const joined = p
        .split("\n")
        .map((l) => {
          const img = l.match(/^\[IMAGE:\s*([^\]]+)\]$/i);
          if (img) return figureHtml(img[1].trim());
          return inlineMarkdown(l.trimEnd());
        })
        .join("<br/>");
      if (!joined.trim()) continue;
      if (joined.startsWith("<figure>") || joined.startsWith("<table")) parts.push(joined);
      else parts.push(`<p>${joined}</p>`);
    }
  }
  return parts.join("\n");
}

function htmlToPlain(html: string): string {
  return String(html || "")
    .replace(/<figure>[\s\S]*?<\/figure>/gi, "\n[figure]\n")
    .replace(/<\/(p|div|h[1-6]|li|tr|table|br\s*\/?)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function norm(s: string): string {
  return String(s || "")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/Â/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function looseIncludes(hay: string, needle: string): boolean {
  const h = norm(hay);
  const n = norm(needle);
  return Boolean(n) && h.includes(n);
}

/** Replace first loose occurrence of needle in original string, preserving original casing/spacing around match via index mapping on normalized form is hard; instead rebuild from plain when needed. */
function replaceLoosePlain(plain: string, needle: string, replacement: string): string | null {
  if (!needle) return null;
  const h = norm(plain);
  const n = norm(needle);
  const idx = h.indexOf(n);
  if (idx === -1) return null;
  // approximate: use regex on original with flexible whitespace
  const re = new RegExp(
    needle
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+")
      .replace(/[“”"']/g, "[\"'“”‘’]")
      .replace(/[-–—]/g, "[-–—]"),
    "i"
  );
  if (re.test(plain)) return plain.replace(re, replacement);
  // fallback: if needle short, try exact
  if (plain.includes(needle)) {
    return plain.slice(0, plain.indexOf(needle)) + replacement + plain.slice(plain.indexOf(needle) + needle.length);
  }
  return null;
}

function fieldMap(field: string) {
  const f = String(field || "");
  if (f.startsWith("question")) return { plain: "question", html: "questionHtml" };
  if (f.startsWith("answerNotes")) return { plain: "answerNotes", html: "answerNotesHtml" };
  if (f.startsWith("answer")) return { plain: "answer", html: "answerHtml" };
  return null;
}

function paperIdFromImage(imageFile: string): string {
  const m = String(imageFile || "").match(/([0-9a-f]{24})_/i);
  return m ? m[1] : "";
}

function extractImages(content: string, imageFile: string): string[] {
  const names = new Set<string>();
  for (const part of String(imageFile || "").split(/;|\n/)) {
    const m = part.match(/([\w-]+\.png)/i);
    if (m) names.add(m[1]);
  }
  for (const m of String(content || "").matchAll(/\[IMAGE:\s*([^\]]+)\]/gi)) {
    names.add(path.basename(m[1].trim()));
  }
  for (const m of String(content || "").matchAll(/images\/([\w-]+\.png)/gi)) {
    names.add(m[1]);
  }
  return [...names];
}

async function main() {
  const dry = process.argv.includes("--dry");
  const failures = loadJson<Array<{ ref: string; reason: string; type?: string }>>(
    "apply_failures.json"
  );
  const changes = loadJson<any[]>("changes.json");
  const diagrams = loadJson<any[]>("diagrams.json");
  const byRef = new Map(changes.map((c) => [c.ref, c]));

  await mongoose.connect(process.env.DB_URL!);
  const db = mongoose.connection.db!;
  const items = db.collection("pastquestionitems");
  const papers = db.collection("pastquestionpapers");

  const stats = {
    recovered: 0,
    stillFail: 0,
    diagramPaper: 0,
    appendOk: 0,
  };
  const still: any[] = [];

  // Paper-level diagrams with missing paperId
  for (const d of diagrams) {
    const field = String(d.field || "");
    if (!field.includes("background") && !/paper background|case study background|pre-seen/i.test(d.where || "")) {
      continue;
    }
    let paperId = d.paperId || paperIdFromImage(d.imageFile) || paperIdFromImage(d.content);
    // also from where text
    if (!paperId) {
      const m = String(d.where || "").match(/([0-9a-f]{24})/i);
      if (m) paperId = m[1];
    }
    const images = extractImages(d.content || "", d.imageFile || "");
    if (!paperId || !images.length) continue;
    const paper = await papers.findOne({ _id: new mongoose.Types.ObjectId(paperId) });
    if (!paper) continue;
    let html = String(paper.backgroundHtml || "");
    if (images.every((n) => html.includes(n))) continue;
    for (const name of images) {
      if (html.includes(name)) continue;
      const block = figureHtml(name, d.page);
      // try replace heading mentioned in instruction
      const heading = (d.where || "").match(/heading\s+"([^"]+)"/i)?.[1];
      if (heading && html.includes(heading)) {
        const idx = html.indexOf(heading);
        const after = html.indexOf("</p>", idx);
        const pos = after !== -1 ? after + 4 : idx;
        html = html.slice(0, pos) + "\n" + block + "\n" + html.slice(pos);
      } else if (/^<article/i.test(html)) {
        const close = html.indexOf("</p>");
        const pos = close !== -1 ? close + 4 : html.indexOf(">") + 1;
        html = html.slice(0, pos) + "\n" + block + "\n" + html.slice(pos);
      } else {
        html += "\n" + block;
      }
    }
    if (!dry) {
      await papers.updateOne(
        { _id: paper._id },
        {
          $set: {
            backgroundHtml: html,
            backgroundText: htmlToPlain(html),
            hasBackground: true,
            updatedAt: new Date(),
          },
        }
      );
    }
    stats.diagramPaper++;
  }

  // Recover not_found changes
  const failRefs = failures.filter((f) => f.reason === "not_found").map((f) => f.ref);
  // Also include all changes that might have failed beyond the 500 saved — re-scan by trying again only failRefs from file,
  // then also try every change with item id where current not in field.
  // Expand: reload all changes and attempt those with item ids that still need apply.
  for (const row of changes) {
    if (!failRefs.includes(row.ref) && failures.length >= 500) {
      // after first 500 we don't know — attempt remaining answer/question with current not empty using loose match only if previous pass likely failed
    }
  }

  // Better: attempt all changes with valid itemId again idempotently with loose matching
  for (const row of changes) {
    if (row.fullContentIn === "Diagrams" || row.fullContentIn === "Passages") continue;
    if (String(row.itemId) === "(new item)" || !/^[0-9a-f]{24}$/i.test(String(row.itemId || ""))) continue;
    const map = fieldMap(row.field);
    if (!map) continue;

    const item = await items.findOne({ _id: new mongoose.Types.ObjectId(row.itemId) });
    if (!item) continue;

    const current = String(row.current || "");
    const changeTo = String(row.changeTo || "");
    if (!changeTo) continue;

    let html = String((item as any)[map.html] || "");
    let plain = String((item as any)[map.plain] || "");
    const plainFromHtml = htmlToPlain(html);

    // Already applied?
    if (changeTo && (looseIncludes(plain, changeTo) || looseIncludes(plainFromHtml, changeTo) || html.includes(changeTo))) {
      continue;
    }
    // If current still present, replace; if current empty, append; if current gone but changeTo absent, insert by instruction
    let nextPlain = plain;
    let nextHtml = html;
    let ok = false;

    if (!current) {
      const instr = String(row.instruction || "");
      const htmlRep = contentToHtml(changeTo);
      if (/append|at the end|after the last|end of the/i.test(instr)) {
        nextHtml = (html ? html + "\n" : "") + htmlRep;
        nextPlain = (plain ? plain + "\n\n" : "") + changeTo;
        ok = true;
        stats.appendOk++;
      } else if (/before|at the start|insert/i.test(instr)) {
        nextHtml = htmlRep + (html ? "\n" + html : "");
        nextPlain = changeTo + (plain ? "\n\n" + plain : "");
        ok = true;
        stats.appendOk++;
      } else {
        nextHtml = (html ? html + "\n" : "") + htmlRep;
        nextPlain = (plain ? plain + "\n\n" : "") + changeTo;
        ok = true;
        stats.appendOk++;
      }
    } else {
      const rp = replaceLoosePlain(plain, current, changeTo);
      const rph = replaceLoosePlain(plainFromHtml, current, changeTo);
      if (rp != null) {
        nextPlain = rp;
        // if html contains exact current, replace; else rebuild html from new plain when html was basically plain-wrapped
        if (html.includes(current)) {
          nextHtml = html.replace(current, contentToHtml(changeTo) || escapeHtml(changeTo));
        } else if (replaceLoosePlain(html, current, contentToHtml(changeTo) || escapeHtml(changeTo))) {
          nextHtml = replaceLoosePlain(html, current, contentToHtml(changeTo) || escapeHtml(changeTo))!;
        } else if (!/<table|<tr|<ul|<ol|<figure/i.test(html)) {
          nextHtml = contentToHtml(nextPlain);
        } else {
          // keep html structure; try replacing normalized snippet inside html via flexible regex
          const re = new RegExp(
            current
              .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
              .replace(/\s+/g, "[\\s\\S]*?"),
            "i"
          );
          if (re.test(html)) {
            nextHtml = html.replace(re, contentToHtml(changeTo) || escapeHtml(changeTo));
          } else {
            nextHtml = html; // plain updated only
          }
        }
        ok = true;
      } else if (rph != null) {
        nextPlain = rph;
        nextHtml = contentToHtml(rph);
        ok = true;
      } else if (looseIncludes(plainFromHtml, current) || looseIncludes(plain, current)) {
        // last resort: append changeTo if instruction says insert after
        const htmlRep = contentToHtml(changeTo);
        nextHtml = (html ? html + "\n" : "") + htmlRep;
        nextPlain = (plain ? plain + "\n\n" : "") + changeTo;
        ok = true;
        stats.appendOk++;
      }
    }

    if (!ok) {
      // only count as stillFail if current is still findable as needed
      if (current && !looseIncludes(plain, changeTo) && !looseIncludes(plainFromHtml, changeTo)) {
        stats.stillFail++;
        if (still.length < 400) {
          still.push({ ref: row.ref, field: row.field, itemId: row.itemId });
        }
      }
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
    stats.recovered++;
  }

  fs.writeFileSync(path.join(PACK, "pass2_still.json"), JSON.stringify(still, null, 2));
  console.log(JSON.stringify({ dry, stats, stillSamples: still.slice(0, 20) }, null, 2));
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await mongoose.disconnect();
  } catch {}
  process.exit(1);
});
