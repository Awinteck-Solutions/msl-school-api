/**
 * Apply remaining ICAG developer_file work:
 * - still-to-do Changes (text replace / append)
 * - Diagrams Gap/Wrong images
 * - Examiner comment gaps
 * - Passage image/text fixes that fit in cells
 *
 * Usage: npx ts-node --transpile-only src/scripts/applyDeveloperFileRemaining.ts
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

type ChangeRow = {
  ref: string;
  paperId?: string;
  itemId?: string;
  field?: string;
  copy?: string;
  current?: string;
  changeTo?: string;
  instruction?: string;
  fullContentIn?: string;
};

type DiagramRow = {
  ref: string;
  paperId?: string;
  itemId?: string;
  field?: string;
  verdict?: string;
  where?: string;
  content?: string;
  imageFile?: string;
  page?: number | string;
};

type ExaminerRow = {
  paperId?: string;
  itemId?: string;
  commentHtml?: string;
  verdict?: string;
};

function loadJson<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(PACK, name), "utf8")) as T;
}

function oid(v: unknown): string {
  if (!v) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object" && v && "$oid" in (v as object)) {
    return String((v as { $oid: string }).$oid);
  }
  return String(v);
}

function isObjectId(v: unknown): boolean {
  return /^[0-9a-f]{24}$/i.test(oid(v));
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

function parseTableBlock(block: string): string {
  const lines = block
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => l !== "[TABLE]");
  if (!lines.length) return "";
  const rows = lines.map((line) =>
    line.split("|").map((c) => c.trim())
  );
  const htmlRows = rows
    .map((cells, i) => {
      const tag = i === 0 ? "th" : "td";
      return `<tr>${cells
        .map((c) => `<${tag}>${inlineMarkdown(c)}</${tag}>`)
        .join("")}</tr>`;
    })
    .join("");
  return `<table border="1" cellpadding="4" cellspacing="0">${htmlRows}</table>`;
}

function inlineMarkdown(s: string): string {
  let out = escapeHtml(s);
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\[IMAGE:\s*([^\]]+)\]/gi, (_, f) =>
    figureHtml(String(f).trim())
  );
  return out;
}

/** Convert Change-to plain/markup into HTML suitable for *Html fields. */
function contentToHtml(raw: string): string {
  const text = String(raw || "").replace(/\r\n/g, "\n").trim();
  if (!text) return "";

  // Pure image marker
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
    const paras = chunk.split(/\n{2,}/);
    for (const p of paras) {
      const lines = p.split("\n").map((l) => l.trimEnd());
      const joined = lines
        .map((l) => {
          const img = l.match(/^\[IMAGE:\s*([^\]]+)\]$/i);
          if (img) return figureHtml(img[1].trim());
          return inlineMarkdown(l);
        })
        .join("<br/>");
      if (!joined.trim()) continue;
      if (joined.startsWith("<figure>") || joined.startsWith("<table")) {
        parts.push(joined);
      } else {
        parts.push(`<p>${joined}</p>`);
      }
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
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normSpace(s: string): string {
  return String(s || "").replace(/\s+/g, " ").trim();
}

function findReplaceOnce(
  haystack: string,
  needle: string,
  replacement: string
): { ok: boolean; result: string } {
  if (!haystack) return { ok: false, result: haystack };
  if (!needle) return { ok: false, result: haystack };
  const idx = haystack.indexOf(needle);
  if (idx !== -1) {
    return {
      ok: true,
      result:
        haystack.slice(0, idx) + replacement + haystack.slice(idx + needle.length),
    };
  }
  // whitespace-flexible
  const n = normSpace(needle);
  if (!n) return { ok: false, result: haystack };
  const re = new RegExp(
    n
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+"),
    "m"
  );
  if (!re.test(haystack)) return { ok: false, result: haystack };
  return { ok: true, result: haystack.replace(re, replacement) };
}

function fieldTargets(field: string): {
  scope: "item" | "paper" | "skip";
  plain?: string;
  html?: string;
  direct?: string;
} {
  const f = String(field || "").trim();
  if (f === "question" || f === "question (formatted copy only)") {
    return { scope: "item", plain: "question", html: "questionHtml" };
  }
  if (f === "question (plain copy only)") {
    return { scope: "item", plain: "question" };
  }
  if (f === "answer" || f === "answer (formatted copy only)") {
    return { scope: "item", plain: "answer", html: "answerHtml" };
  }
  if (f === "answer (plain copy only)") {
    return { scope: "item", plain: "answer" };
  }
  if (
    f === "answerNotes" ||
    f === "answerNotes (formatted copy only)"
  ) {
    return { scope: "item", plain: "answerNotes", html: "answerNotesHtml" };
  }
  if (f === "answerNotes (plain copy only)") {
    return { scope: "item", plain: "answerNotes" };
  }
  if (f === "marks") return { scope: "item", direct: "marks" };
  if (f === "number") return { scope: "item", direct: "number" };
  if (f === "background" || f === "backgroundHtml (paper case study)") {
    return { scope: "paper", plain: "backgroundText", html: "backgroundHtml" };
  }
  return { scope: "skip" };
}

function extractImageNames(content: string, imageFile: string): string[] {
  const names = new Set<string>();
  if (imageFile) {
    for (const part of String(imageFile).split(/;|\n/)) {
      const m = part.match(/([\w-]+\.png)/i);
      if (m) names.add(m[1]);
    }
  }
  for (const m of String(content || "").matchAll(/\[IMAGE:\s*([^\]]+)\]/gi)) {
    names.add(path.basename(m[1].trim()));
  }
  return [...names];
}

async function main() {
  const dry = process.argv.includes("--dry");
  const changes = loadJson<ChangeRow[]>("changes.json");
  const diagrams = loadJson<DiagramRow[]>("diagrams.json");
  const examiners = loadJson<ExaminerRow[]>("examiners.json");
  const todo = loadJson<Array<{ ref: string; kind: string }>>("todo.json");
  const skipRefs = new Set(
    todo
      .filter((t) =>
        ["No action needed", "Keep the ICAG misprint", "Check after import"].includes(
          t.kind
        )
      )
      .map((t) => t.ref)
  );

  if (!process.env.DB_URL) throw new Error("DB_URL missing");
  await mongoose.connect(process.env.DB_URL);
  const db = mongoose.connection.db!;
  const items = db.collection("pastquestionitems");
  const papers = db.collection("pastquestionpapers");
  const insights = db.collection("pastquestioninsights");

  const stats = {
    changeApplied: 0,
    changeSkipped: 0,
    changeFailed: 0,
    changeStructural: 0,
    diagramApplied: 0,
    diagramSkipped: 0,
    examinerApplied: 0,
    examinerSkipped: 0,
  };
  const failures: Array<Record<string, unknown>> = [];

  // ---------- 1) Diagrams ----------
  for (const d of diagrams) {
    const images = extractImageNames(d.content || "", d.imageFile || "");
    if (!images.length) {
      stats.diagramSkipped++;
      continue;
    }
    // Prefer paper background when field says so
    const field = String(d.field || "");
    const toPaper =
      field.includes("background") ||
      /case study material|paper'?s? (case study )?background|paper-level background/i.test(
        d.where || ""
      );

    const figBlocks = images
      .map((name) => figureHtml(name, d.page))
      .join("\n");

    if (toPaper && isObjectId(d.paperId)) {
      const paper = await papers.findOne({
        _id: new mongoose.Types.ObjectId(oid(d.paperId)),
      });
      if (!paper) {
        stats.diagramSkipped++;
        failures.push({ type: "diagram", ref: d.ref, reason: "paper_missing" });
        continue;
      }
      let html = String(paper.backgroundHtml || "");
      if (images.every((n) => html.includes(n))) {
        stats.diagramSkipped++;
        continue;
      }
      // Replace descriptive figure captions when present; else append near end of intro
      let next = html;
      for (const name of images) {
        if (next.includes(name)) continue;
        const block = figureHtml(name, d.page);
        // replace existing figure with matching caption keywords from content
        const replaced = next.replace(
          /<figure>[\s\S]*?<\/figure>/i,
          (match) => {
            if (images.some((n) => match.includes(n))) return match;
            // only replace first descriptive figure once
            if (!/figcaption|Organizational Structure|Fig\.\s*\d/i.test(match)) {
              return match;
            }
            return block;
          }
        );
        if (replaced !== next) {
          next = replaced;
        } else {
          // insert after first heading/paragraph if early page, else append before </article>
          const open = next.match(/<article[^>]*>/i);
          const start = open ? open.index! + open[0].length : 0;
          const pClose = next.indexOf("</p>", start);
          const pos =
            pClose !== -1 && Number(d.page) <= 5 ? pClose + 4 : next.lastIndexOf("</article>");
          if (pos > 0) {
            next = next.slice(0, pos) + "\n" + block + "\n" + next.slice(pos);
          } else {
            next = next + "\n" + block;
          }
        }
      }
      if (!dry && next !== html) {
        await papers.updateOne(
          { _id: paper._id },
          {
            $set: {
              backgroundHtml: next,
              backgroundText: htmlToPlain(next),
              hasBackground: true,
              updatedAt: new Date(),
            },
          }
        );
      }
      stats.diagramApplied++;
      continue;
    }

    if (!isObjectId(d.itemId)) {
      stats.diagramSkipped++;
      failures.push({ type: "diagram", ref: d.ref, reason: "no_item_id", field });
      continue;
    }

    const item = await items.findOne({
      _id: new mongoose.Types.ObjectId(oid(d.itemId)),
    });
    if (!item) {
      stats.diagramSkipped++;
      failures.push({ type: "diagram", ref: d.ref, reason: "item_missing" });
      continue;
    }

    const targetField =
      field.startsWith("answerNotes")
        ? "answerNotesHtml"
        : field.startsWith("answer")
          ? "answerHtml"
          : "questionHtml";
    const plainField =
      targetField === "answerNotesHtml"
        ? "answerNotes"
        : targetField === "answerHtml"
          ? "answer"
          : "question";

    let html = String((item as any)[targetField] || "");
    if (images.every((n) => html.includes(n))) {
      stats.diagramSkipped++;
      continue;
    }

    let next = html;
    // Prefer replacing an existing descriptive figure / placeholder table
    for (const name of images) {
      if (next.includes(name)) continue;
      const block = figureHtml(name, d.page);
      if (/<figure>/i.test(next) && /figcaption/i.test(next)) {
        let replacedOnce = false;
        next = next.replace(/<figure>[\s\S]*?<\/figure>/i, (match) => {
          if (replacedOnce || match.includes(name)) return match;
          replacedOnce = true;
          return block;
        });
        if (replacedOnce) continue;
      }
      // append content HTML when sheet provides table text + image
      const contentHtml = contentToHtml(String(d.content || `[IMAGE: ${name}]`));
      next = (next ? next + "\n" : "") + (contentHtml || block);
    }

    if (!dry) {
      await items.updateOne(
        { _id: item._id },
        {
          $set: {
            [targetField]: next,
            [plainField]: htmlToPlain(next),
            updatedAt: new Date(),
          },
        }
      );
    }
    stats.diagramApplied++;
  }

  // ---------- 2) Examiner comments ----------
  for (const ex of examiners) {
    if (!isObjectId(ex.itemId) || !ex.commentHtml) {
      stats.examinerSkipped++;
      continue;
    }
    const item = await items.findOne({
      _id: new mongoose.Types.ObjectId(oid(ex.itemId)),
    });
    if (!item) {
      stats.examinerSkipped++;
      continue;
    }
    const html = contentToHtml(String(ex.commentHtml));
    const existing = String((item as any).answerNotesHtml || "");
    if (normSpace(htmlToPlain(existing)) === normSpace(htmlToPlain(html))) {
      stats.examinerSkipped++;
      continue;
    }
    if (!dry) {
      await items.updateOne(
        { _id: item._id },
        {
          $set: {
            answerNotesHtml: html,
            answerNotes: htmlToPlain(html),
            updatedAt: new Date(),
          },
        }
      );
    }
    stats.examinerApplied++;
  }

  // ---------- 3) Still-to-do / Changes text rows ----------
  for (const row of changes) {
    if (skipRefs.has(row.ref)) {
      stats.changeSkipped++;
      continue;
    }
    if (row.fullContentIn === "Diagrams" || row.fullContentIn === "Passages") {
      // handled by diagram/passage passes
      stats.changeSkipped++;
      continue;
    }

    const targets = fieldTargets(String(row.field || ""));
    if (targets.scope === "skip") {
      if (String(row.field) === "missing_item" || String(row.itemId) === "(new item)") {
        stats.changeStructural++;
      } else if (String(row.field || "").startsWith("insight")) {
        // insight delete / edit
        const m = String(row.field).match(/insight\s+(\w+)\[(\d+)\]/i);
        if (m && isObjectId(row.itemId)) {
          // itemId in insight rows is actually insight id in some refs; todo used Insight <id>
        }
        stats.changeStructural++;
      } else {
        stats.changeSkipped++;
      }
      continue;
    }

    // Structural number splits / merges: only apply simple renames
    if (targets.direct === "number") {
      const nextNum = String(row.changeTo || "").trim();
      const instr = String(row.instruction || "");
      const structural =
        /split|merge|relabel|separate items|two items|four items|three items/i.test(
          instr + " " + nextNum
        ) && !/^[0-9A-Za-z()[\] ./_-]{1,40}$/.test(nextNum);
      if (structural || !isObjectId(row.itemId)) {
        // allow simple short renames only
        if (
          isObjectId(row.itemId) &&
          nextNum &&
          nextNum.length <= 40 &&
          !/split|merge/i.test(instr)
        ) {
          if (!dry) {
            await items.updateOne(
              { _id: new mongoose.Types.ObjectId(oid(row.itemId)) },
              { $set: { number: nextNum, updatedAt: new Date() } }
            );
          }
          stats.changeApplied++;
        } else {
          stats.changeStructural++;
        }
        continue;
      }
      if (!dry) {
        await items.updateOne(
          { _id: new mongoose.Types.ObjectId(oid(row.itemId)) },
          { $set: { number: nextNum, updatedAt: new Date() } }
        );
      }
      stats.changeApplied++;
      continue;
    }

    if (targets.direct === "marks") {
      const n = Number(String(row.changeTo).replace(/[^\d.]/g, ""));
      if (!isObjectId(row.itemId) || !Number.isFinite(n)) {
        stats.changeStructural++;
        continue;
      }
      if (!dry) {
        await items.updateOne(
          { _id: new mongoose.Types.ObjectId(oid(row.itemId)) },
          { $set: { marks: n, updatedAt: new Date() } }
        );
      }
      stats.changeApplied++;
      continue;
    }

    const current = String(row.current || "");
    const changeTo = String(row.changeTo || "");
    if (!changeTo && !current) {
      stats.changeSkipped++;
      continue;
    }

    if (targets.scope === "paper") {
      if (!isObjectId(row.paperId)) {
        stats.changeStructural++;
        continue;
      }
      const paper = await papers.findOne({
        _id: new mongoose.Types.ObjectId(oid(row.paperId)),
      });
      if (!paper) {
        stats.changeFailed++;
        failures.push({ type: "change", ref: row.ref, reason: "paper_missing" });
        continue;
      }
      let html = String(paper.backgroundHtml || "");
      let plain = String(paper.backgroundText || "");
      const htmlRep = contentToHtml(changeTo) || escapeHtml(changeTo);
      let ok = false;
      if (current) {
        const r1 = findReplaceOnce(html, current, htmlRep);
        const r1b = findReplaceOnce(html, escapeHtml(current), htmlRep);
        if (r1.ok) {
          html = r1.result;
          ok = true;
        } else if (r1b.ok) {
          html = r1b.result;
          ok = true;
        }
        const r2 = findReplaceOnce(plain, current, changeTo);
        if (r2.ok) {
          plain = r2.result;
          ok = true;
        }
      } else {
        html = (html ? html + "\n" : "") + htmlRep;
        plain = (plain ? plain + "\n\n" : "") + changeTo;
        ok = true;
      }
      if (!ok) {
        stats.changeFailed++;
        failures.push({ type: "change", ref: row.ref, reason: "not_found_paper" });
        continue;
      }
      if (!dry) {
        await papers.updateOne(
          { _id: paper._id },
          {
            $set: {
              backgroundHtml: html,
              backgroundText: plain || htmlToPlain(html),
              hasBackground: true,
              updatedAt: new Date(),
            },
          }
        );
      }
      stats.changeApplied++;
      continue;
    }

    if (!isObjectId(row.itemId)) {
      stats.changeStructural++;
      continue;
    }

    const item = await items.findOne({
      _id: new mongoose.Types.ObjectId(oid(row.itemId)),
    });
    if (!item) {
      stats.changeFailed++;
      failures.push({ type: "change", ref: row.ref, reason: "item_missing" });
      continue;
    }

    const $set: Record<string, unknown> = { updatedAt: new Date() };
    let ok = false;
    const copy = String(row.copy || "both");

    if (targets.html && copy !== "plain") {
      let html = String((item as any)[targets.html] || "");
      const htmlRep = contentToHtml(changeTo) || escapeHtml(changeTo);
      if (!current) {
        html = (html ? html + "\n" : "") + htmlRep;
        ok = true;
      } else {
        const r = findReplaceOnce(html, current, htmlRep);
        const r2 = findReplaceOnce(html, escapeHtml(current), htmlRep);
        // also try replacing inside tags-stripped by substituting first plain occurrence via regex on text nodes — fallback: replace plain and rebuild html if html had no tags usefully
        if (r.ok) {
          html = r.result;
          ok = true;
        } else if (r2.ok) {
          html = r2.result;
          ok = true;
        } else {
          // If HTML empty but plain has content, set html from replaced plain
          const plainNow = String((item as any)[targets.plain!] || "");
          const pr = findReplaceOnce(plainNow, current, changeTo);
          if (pr.ok) {
            html = contentToHtml(pr.result);
            ok = true;
          }
        }
      }
      if (ok) {
        $set[targets.html] = html;
        if (targets.plain && copy !== "formatted") {
          $set[targets.plain] = htmlToPlain(html);
        }
      }
    }

    if (targets.plain && copy !== "formatted") {
      let plain = String((item as any)[targets.plain] || "");
      if ($set[targets.plain!] != null) {
        // already rebuilt from html
        ok = true;
      } else if (!current) {
        plain = (plain ? plain + "\n\n" : "") + changeTo;
        $set[targets.plain] = plain;
        ok = true;
      } else {
        const r = findReplaceOnce(plain, current, changeTo);
        if (r.ok) {
          $set[targets.plain] = r.result;
          ok = true;
        }
      }
    }

    if (!ok) {
      stats.changeFailed++;
      failures.push({
        type: "change",
        ref: row.ref,
        reason: "not_found",
        field: row.field,
        itemId: row.itemId,
      });
      continue;
    }

    if (!dry) {
      await items.updateOne({ _id: item._id }, { $set });
    }
    stats.changeApplied++;
  }

  // ---------- 4) Insight deletes from todo ----------
  const insightTodos = todo.filter((t) => String(t.ref).startsWith("Insight "));
  for (const t of insightTodos) {
    const id = String(t.ref).replace(/^Insight\s+/, "");
    if (!isObjectId(id)) continue;
    // Kind is usually "Insight: delete this part" — need field from todo pack
  }
  const todoFull = loadJson<
    Array<{ ref: string; kind: string; field: string; instruction: string }>
  >("todo.json");
  for (const t of todoFull) {
    if (!String(t.ref).startsWith("Insight ")) continue;
    const id = String(t.ref).replace(/^Insight\s+/, "");
    if (!isObjectId(id)) continue;
    const m = String(t.field || "").match(/insight\s+(\w+)\[(\d+)\]/i);
    if (!m) {
      stats.changeStructural++;
      continue;
    }
    const key = m[1];
    const idx = Number(m[2]);
    const doc = await insights.findOne({
      _id: new mongoose.Types.ObjectId(id),
    });
    if (!doc) {
      stats.changeFailed++;
      continue;
    }
    const arr = Array.isArray((doc as any)[key]) ? [...(doc as any)[key]] : null;
    if (!arr || idx < 0 || idx >= arr.length) {
      stats.changeFailed++;
      continue;
    }
    if (/delete/i.test(t.kind + " " + t.instruction)) {
      arr.splice(idx, 1);
      if (!dry) {
        await insights.updateOne(
          { _id: doc._id },
          { $set: { [key]: arr, updatedAt: new Date() } }
        );
      }
      stats.changeApplied++;
    } else {
      stats.changeStructural++;
    }
  }

  const failPath = path.join(PACK, "apply_failures.json");
  fs.writeFileSync(failPath, JSON.stringify(failures.slice(0, 500), null, 2));
  console.log(JSON.stringify({ dry, stats, failureSamples: failures.slice(0, 25), failPath }, null, 2));
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await mongoose.disconnect();
  } catch {}
  process.exit(1);
});
