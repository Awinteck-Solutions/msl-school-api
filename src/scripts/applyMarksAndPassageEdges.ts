/**
 * Finish remaining mark-text suffixes and passage move/merge edge cases.
 * Usage: npx tsx src/scripts/applyMarksAndPassageEdges.ts
 */
import * as fs from "fs";
import * as path from "path";
import * as dotenv from "dotenv";
import mongoose from "mongoose";
import {
  expandPseudoTables,
  htmlToPlainText,
  sanitizeQuestionHtml,
} from "../Features/pastQuestion/controllers/pastQuestionFormat";

dotenv.config();

const PACK = path.resolve(process.cwd(), "../developer_file/_apply_pack");

type PaperDetail = {
  ref: string;
  paperId?: string;
  instruction?: string;
  changeTo?: string;
  verdict?: string;
  current?: string;
};

type Passage = {
  id?: string;
  paperId?: string;
  title?: string;
  verdict?: string;
  where?: string;
  content?: string;
  note?: string;
};

function loadJson<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(PACK, name), "utf8")) as T;
}

function contentToHtml(raw: string): string {
  let text = String(raw || "").replace(/\r\n/g, "\n").trim();
  if (!text) return "";
  text = expandPseudoTables(
    text.replace(
      /\[TABLE\]([\s\S]*?)\[\/TABLE\]/gi,
      (_m, body) => `[TABLE]${body}[/TABLE]`
    )
  );
  // If expand already produced tables, still convert markdown leftovers.
  if (/<table[\s>]/i.test(text) && !/\*\*|\[TABLE\]/i.test(text)) {
    return sanitizeQuestionHtml(text);
  }

  const parts: string[] = [];
  // Convert [TABLE] blocks first via expandPseudoTables on wrapped form
  text = expandPseudoTables(
    text.replace(
      /(^|\n)((?:[^\n]*\|[^\n]*\n?)+)/g,
      (m) => m // leave pipes; expandPseudoTables needs [TABLE] markers
    )
  );

  // Manual: wrap remaining [TABLE] if any
  text = expandPseudoTables(text);

  const chunks = text.split(/\n{2,}/);
  for (const chunk of chunks) {
    const lines = chunk.split("\n").map((l) => l.trimEnd());
    if (/^\s*\[TABLE\]/i.test(chunk) || lines.some((l) => l.includes("|") && lines.length >= 2 && lines.filter((x) => x.includes("|")).length >= 2)) {
      const withMarkers = /\[TABLE\]/i.test(chunk)
        ? chunk
        : `[TABLE]\n${chunk}\n[/TABLE]`;
      parts.push(expandPseudoTables(withMarkers));
      continue;
    }
    const htmlLines = lines.map((l) => {
      let s = l
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      s = s.replace(/_(s|f|m)/g, "<sub>$1</sub>");
      return s;
    });
    parts.push(`<p>${htmlLines.join("<br/>")}</p>`);
  }
  return sanitizeQuestionHtml(parts.join("\n"));
}

function appendMarksText(
  plain: string,
  html: string,
  marksText: string
): { plain: string; html: string; changed: boolean } {
  const mark = String(marksText || "").trim();
  if (!mark) return { plain, html, changed: false };
  const already =
    new RegExp(mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*"), "i").test(
      plain + html
    ) || /\(\s*\d+\s*marks?\s*\)\s*$/i.test(plain.trim());
  if (already && new RegExp(mark.replace(/\s+/g, "\\s*"), "i").test(plain + html)) {
    return { plain, html, changed: false };
  }
  // Avoid double-append if any marks already at end
  if (/\(\s*\d+\s*marks?\s*\)\s*$/i.test(plain.trim()) || /\(\s*\d+\s*marks?\s*\)\s*<\/p>\s*$/i.test(html.trim())) {
    // replace trailing marks with exact ICAG form if different spacing
    const nextPlain = plain.replace(/\(\s*\d+\s*marks?\s*\)\s*$/i, mark);
    const nextHtml = html.replace(/\(\s*\d+\s*marks?\s*\)(\s*<\/p>)?\s*$/i, `${mark}$1`);
    return { plain: nextPlain, html: nextHtml, changed: nextPlain !== plain || nextHtml !== html };
  }
  const nextPlain = `${plain.replace(/\s*$/, "")}\n${mark}`;
  let nextHtml = html.trim();
  if (/<\/p>\s*$/i.test(nextHtml)) {
    nextHtml = nextHtml.replace(/<\/p>\s*$/i, `<br/>${mark}</p>`);
  } else if (nextHtml) {
    nextHtml = `${nextHtml}<p>${mark}</p>`;
  } else {
    nextHtml = `<p>${mark}</p>`;
  }
  return { plain: nextPlain, html: nextHtml, changed: true };
}

function parseOidMarks(changeTo: string): Array<{ id: string; marks: string }> {
  const out: Array<{ id: string; marks: string }> = [];
  const re =
    /([0-9a-f]{24})\s*:\s*(\([^)]*marks?\))|(?:^|\n)\s*([0-9a-f]{24})[^\n]*?(\(\s*\d+\s*marks?\))/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(changeTo))) {
    if (m[1] && m[2]) out.push({ id: m[1], marks: m[2] });
    else if (m[3] && m[4]) out.push({ id: m[3], marks: m[4] });
  }
  // also "on item 6ab... , "(7 marks)"" patterns from instruction
  return out;
}

function parseInstrOidMarks(instruction: string, changeTo: string): Array<{ id: string; marks: string }> {
  const out: Array<{ id: string; marks: string }> = [];
  const fromChange = parseOidMarks(changeTo);
  out.push(...fromChange);

  // Patterns like: "(7 marks)" on item 6ab..., "(6 marks)" on 6ab...
  const re1 =
    /\((\s*\d+\s*marks?)\)\s*on\s+(?:item\s+)?([0-9a-f]{24})/gi;
  let m: RegExpExecArray | null;
  while ((m = re1.exec(instruction))) {
    out.push({ id: m[2], marks: `(${m[1].replace(/\s+/g, " ").trim()})` });
  }

  // Patterns like: 2(a) item 6ab..., 2(b) 6ab... with changeTo lines "2(a): (6 marks)"
  const idsInInstr = [...instruction.matchAll(/([0-9a-f]{24})/gi)].map((x) => x[1]);
  const markLines = [
    ...changeTo.matchAll(
      /(?:^|\n)\s*([^:\n]+):\s*(\(\s*\d+\s*marks?\s*\)|\(\s*\d+marks?\s*\)|\(\s*\d+\s*marks\))/gi
    ),
  ];
  if (idsInInstr.length && markLines.length && idsInInstr.length === markLines.length) {
    markLines.forEach((ml, i) => {
      out.push({ id: idsInInstr[i], marks: ml[2].replace(/\s+/g, " ").replace(/\(\s+/,"(").replace(/\s+\)/,")") });
      // preserve odd spacing if explicitly in changeTo like "( 7 marks)"
      out[out.length - 1].marks = ml[2].trim();
    });
  } else if (idsInInstr.length && markLines.length) {
    // map by order listed in instruction for part marks
    const limited = Math.min(idsInInstr.length, markLines.length);
    for (let i = 0; i < limited; i++) {
      out.push({ id: idsInInstr[i], marks: markLines[i][2].trim() });
    }
  }

  // Deduplicate by id (last wins)
  const map = new Map<string, string>();
  for (const row of out) map.set(row.id, row.marks);
  return [...map.entries()].map(([id, marks]) => ({ id, marks }));
}

async function setItemFields(
  items: mongoose.mongo.Collection,
  id: string,
  patch: Record<string, unknown>
) {
  await items.updateOne(
    { _id: new mongoose.Types.ObjectId(id) },
    { $set: { ...patch, updatedAt: new Date() } }
  );
}

async function main() {
  const dry = process.argv.includes("--dry");
  await mongoose.connect(process.env.DB_URL as string);
  const db = mongoose.connection.db!;
  const items = db.collection("pastquestionitems");
  const papers = db.collection("pastquestionpapers");

  const paperDetails = loadJson<PaperDetail[]>("paper_details.json");
  const passages = loadJson<Passage[]>("passages.json");
  const log: Array<Record<string, unknown>> = [];
  const stats = { marksUpdated: 0, marksSkipped: 0, passagesUpdated: 0, otherUpdated: 0 };

  // ---------- MARKS ----------
  const markRows = paperDetails.filter((r) =>
    /Gap: put this there/i.test(r.verdict || "") &&
    /printed (part )?mark|Add each printed|Insert ICAG's printed part marks|Add ICAG's printed marks|Insert each printed mark/i.test(
      r.instruction || ""
    )
  );

  for (const r of markRows) {
    const pairs = parseInstrOidMarks(r.instruction || "", r.changeTo || "");
    // Special free-text rows without ids in changeTo (U0680, U0871, U0889, U1526, U1600)
    if (!pairs.length) {
      // Try to resolve by paper + part numbers from changeTo
      if (!r.paperId) {
        stats.marksSkipped++;
        log.push({ ref: r.ref, status: "skip_no_pairs" });
        continue;
      }
      const paperItems = await items
        .find({ paper: new mongoose.Types.ObjectId(r.paperId) })
        .project({ number: 1, question: 1, questionHtml: 1, answer: 1, answerHtml: 1 })
        .toArray();

      const lines = String(r.changeTo || "").split(/\n|;/).map((l) => l.trim()).filter(Boolean);
      let touched = 0;
      for (const line of lines) {
        // 1(a)(i) "(4 marks)" or 1(a): (6 marks) or Question text: 4(a)i) "(4 marks)"
        const m =
          line.match(/([0-9]+(?:\s*\([a-z]+\))?(?:\s*\([ivx]+\))?|[0-9]+\([a-z]+\)(?:\([ivx]+\))?|[0-9]+\([a-z]+\)i{1,3}|[0-9]+\([a-z]+\)(?:i{1,3}|\([ivx]+\))?)\s*[:\"]?\s*.*?(\(\s*\d+\s*marks?\s*\)|\(\s*\d+marks?\))/i) ||
          line.match(/(?:^|\s)([0-9]+(?:\([a-zivx0-9]+\))+|[0-9]+\([a-z]+\)|[0-9]+\([a-z]+\)\([ivx]+\))\D*?(\(\s*\d+\s*marks?\s*\))/i);
        // Simpler extraction
        const markMatch = line.match(/(\(\s*\d+\s*marks?\s*\)|\(\s*\d+marks?\))/i);
        if (!markMatch) continue;
        const marks = markMatch[1];
        // find part label before marks
        const labelMatch = line.match(
          /([0-9]+\s*(?:\([a-z]+\)|\([ivx]+\)|\([a-z]+\)\([ivx]+\)|\([a-z]+\)i+|i{1,3})+)/i
        ) || line.match(/([0-9]+\([a-z]+\)(?:i{1,3}|\([ivx]+\))?)/i);
        if (!labelMatch) continue;
        let label = labelMatch[1].replace(/\s+/g, "");
        // normalize 4(a)i) -> 4(a)i
        label = label.replace(/\)+$/, ")");
        const variants = [
          label,
          label.replace(/\)/g, ""),
          label.toLowerCase(),
        ];
        const item = paperItems.find((it) => {
          const n = String(it.number || "").replace(/\s+/g, "");
          return variants.some(
            (v) =>
              n === v ||
              n === v.replace(/\)/g, "") ||
              n.toLowerCase() === v.toLowerCase() ||
              n.replace(/\(/g, "").replace(/\)/g, "") ===
                v.replace(/\(/g, "").replace(/\)/g, "")
          );
        });
        if (!item) continue;
        const field = /answer text|end of the .* answer/i.test(line) || /answer text/i.test(r.changeTo || "") && /answer/i.test(line)
          ? "answer"
          : "question";
        // For mixed U0680 style, detect answer vs question from prefix
        let useAnswer = /answer text/i.test(String(r.changeTo || "").slice(0, String(r.changeTo).indexOf(line) + 1)) &&
          String(r.changeTo || "").toLowerCase().lastIndexOf("answer text") <
            String(r.changeTo || "").toLowerCase().indexOf(line.toLowerCase().slice(0, 12));
        // Better: if line mentions answer
        if (/answer/i.test(line)) useAnswer = true;
        if (/question text/i.test(line)) useAnswer = false;

        // U0680 special: first sentence is question, second is answer
        const change = String(r.changeTo || "");
        const ansIdx = change.toLowerCase().indexOf("answer text");
        const lineIdx = change.indexOf(line.slice(0, Math.min(20, line.length)));
        if (ansIdx >= 0 && lineIdx >= ansIdx) useAnswer = true;
        if (change.toLowerCase().includes("question text") && lineIdx >= 0 && lineIdx < (ansIdx < 0 ? Infinity : ansIdx)) {
          useAnswer = false;
        }

        const plainKey = useAnswer ? "answer" : "question";
        const htmlKey = useAnswer ? "answerHtml" : "questionHtml";
        const plain = String((item as any)[plainKey] || "");
        const html = String((item as any)[htmlKey] || "");
        const next = appendMarksText(plain, html, marks);
        if (next.changed && !dry) {
          await setItemFields(items, String(item._id), {
            [plainKey]: next.plain,
            [htmlKey]: next.html,
          });
        }
        if (next.changed) {
          touched++;
          stats.marksUpdated++;
          log.push({ ref: r.ref, id: String(item._id), number: item.number, marks, field: plainKey, status: "ok" });
        } else {
          stats.marksSkipped++;
        }
      }

      // Also handle Total: 20 marks on last part if requested and not systemic-only
      if (/Total:\s*20 marks/i.test(r.changeTo || "") && /on its own line|after/i.test(r.instruction || "")) {
        const totalItemId = pairs.length ? null : null;
        // find 1(d) or last mentioned
        const lastId = [...(r.changeTo || "").matchAll(/([0-9a-f]{24})/g)].pop()?.[1];
        if (lastId) {
          const it = await items.findOne({ _id: new mongoose.Types.ObjectId(lastId) });
          if (it && !/\(Total:\s*20 marks\)/i.test((it.question || "") + (it.questionHtml || ""))) {
            const next = appendMarksText(String(it.question || ""), String(it.questionHtml || ""), "(Total: 20 marks)");
            // Prefer own line
            if (next.changed && !dry) {
              await setItemFields(items, lastId, {
                question: `${String(it.question || "").replace(/\s*$/, "")}\n(Total: 20 marks)`,
                questionHtml: /<\/p>\s*$/i.test(String(it.questionHtml || ""))
                  ? String(it.questionHtml).replace(/<\/p>\s*$/i, "</p><p>(Total: 20 marks)</p>")
                  : `${it.questionHtml || ""}<p>(Total: 20 marks)</p>`,
              });
              stats.marksUpdated++;
              log.push({ ref: r.ref, id: lastId, status: "total_ok" });
            }
          }
        }
      }

      if (!touched) log.push({ ref: r.ref, status: "no_item_match", pairs: pairs.length });
      continue;
    }

    for (const { id, marks } of pairs) {
      const item = await items.findOne({ _id: new mongoose.Types.ObjectId(id) });
      if (!item) {
        stats.marksSkipped++;
        log.push({ ref: r.ref, id, status: "item_missing" });
        continue;
      }
      const next = appendMarksText(String(item.question || ""), String(item.questionHtml || ""), marks);
      if (!next.changed) {
        stats.marksSkipped++;
        log.push({ ref: r.ref, id, number: item.number, marks, status: "already" });
        continue;
      }
      if (!dry) {
        await setItemFields(items, id, {
          question: next.plain,
          questionHtml: next.html,
        });
      }
      stats.marksUpdated++;
      log.push({ ref: r.ref, id, number: item.number, marks, status: "ok" });
    }

    // Total line for U0604
    if (/Total:\s*20 marks/i.test(r.changeTo || "") && /1\(d\).*Total|after "\(2 marks\)"/i.test(r.instruction || "") || r.ref === "U0604") {
      const last = pairs[pairs.length - 1];
      if (last) {
        const it = await items.findOne({ _id: new mongoose.Types.ObjectId(last.id) });
        if (it && !/\(Total:\s*20 marks\)/i.test((it.question || "") + (it.questionHtml || ""))) {
          if (!dry) {
            await setItemFields(items, last.id, {
              question: `${String(it.question || "").replace(/\s*$/, "")}\n(Total: 20 marks)`,
              questionHtml: /<\/p>\s*$/i.test(String(it.questionHtml || ""))
                ? String(it.questionHtml).replace(/<\/p>\s*$/i, "</p><p>(Total: 20 marks)</p>")
                : `${it.questionHtml || ""}<p>(Total: 20 marks)</p>`,
            });
          }
          stats.marksUpdated++;
          log.push({ ref: r.ref, id: last.id, status: "total_ok" });
        }
      }
    }
  }

  // U0871 / U0889 style with only "(3 marks)" in changeTo but ids in instruction
  for (const r of paperDetails.filter((x) =>
    /Add ICAG's printed marks at the end of each question text/i.test(x.instruction || "")
  )) {
    const instr = r.instruction || "";
    const parts = [
      ...instr.matchAll(
        /"(\(\s*\d+\s*marks?\))"\s*to\s+([0-9]+\([a-z]+\)(?:\([ivx]+\))?|[0-9]+\([a-z]+\)[ivx]*)/gi
      ),
    ];
    // fallback parse: "(3 marks)" to 3(a)(i)
    if (!parts.length) {
      const loose = [
        ...instr.matchAll(/\((\d+)\s*marks?\)[^\n]*?(?:to|on)\s*([0-9]+\([a-z0-9()]+\))/gi),
      ];
      // handle U0871 prose
    }
    if (!r.paperId) continue;
    const paperItems = await items
      .find({ paper: new mongoose.Types.ObjectId(r.paperId) })
      .project({ number: 1, question: 1, questionHtml: 1, answer: 1, answerHtml: 1 })
      .toArray();

    const assignments: Array<{ number: string; marks: string; alsoAnswer?: boolean }> = [];
    // U0871
    if (r.ref === "U0871") {
      assignments.push(
        { number: "3(a)(i)", marks: "(3 marks)" },
        { number: "3(a)(ii)", marks: "(3 marks)" },
        { number: "3(a)(iii)", marks: "(4 marks)" },
        { number: "3(b)(i)", marks: "(5 marks)" },
        { number: "3(b)(ii)", marks: "(5 marks)" }
      );
    }
    if (r.ref === "U0889") {
      assignments.push(
        { number: "3(a)", marks: "(8 marks)" },
        { number: "3(b)", marks: "(4 marks)", alsoAnswer: true },
        { number: "3(c)", marks: "(4 marks)", alsoAnswer: true },
        { number: "3(d)", marks: "(4 marks)", alsoAnswer: true }
      );
    }

    for (const a of assignments) {
      const item = paperItems.find((it) => {
        const n = String(it.number || "").replace(/\s+/g, "");
        const target = a.number.replace(/\s+/g, "");
        return (
          n === target ||
          n === target.replace(/\)/g, "") ||
          n.replace(/\(/g, "").replace(/\)/g, "") ===
            target.replace(/\(/g, "").replace(/\)/g, "")
        );
      });
      if (!item) {
        log.push({ ref: r.ref, number: a.number, status: "number_not_found" });
        continue;
      }
      const q = appendMarksText(String(item.question || ""), String(item.questionHtml || ""), a.marks);
      if (q.changed && !dry) {
        await setItemFields(items, String(item._id), {
          question: q.plain,
          questionHtml: q.html,
        });
        stats.marksUpdated++;
        log.push({ ref: r.ref, id: String(item._id), number: item.number, marks: a.marks, status: "ok" });
      }
      if (a.alsoAnswer) {
        const ans = appendMarksText(String(item.answer || ""), String(item.answerHtml || ""), a.marks);
        if (ans.changed && !dry) {
          await setItemFields(items, String(item._id), {
            answer: ans.plain,
            answerHtml: ans.html,
          });
          stats.marksUpdated++;
          log.push({ ref: r.ref, id: String(item._id), number: item.number, marks: a.marks, field: "answer", status: "ok" });
        }
      }
    }
  }

  // ---------- PASSAGE MOVES ----------
  // 1) Lamiokor scenario: 1(b) -> 1(a)
  {
    const p = passages.find((x) => /Lamiokor and Zenator/i.test(x.title || ""));
    if (p) {
      const srcId = "6ab1f35352006bd778857161";
      const dstId = "6ab1f35352006bd778857160";
      const src = await items.findOne({ _id: new mongoose.Types.ObjectId(srcId) });
      const dst = await items.findOne({ _id: new mongoose.Types.ObjectId(dstId) });
      if (src && dst) {
        const scenarioHtml = contentToHtml(String(p.content || ""));
        const scenarioPlain = htmlToPlainText(scenarioHtml) || String(p.content || "");
        let srcQ = String(src.question || "");
        let srcH = String(src.questionHtml || "");
        let dstQ = String(dst.question || "");
        let dstH = String(dst.questionHtml || "");

        // Remove scenario from src (1b): from Lamiokor to before Required if present
        if (/Lamiokor/i.test(srcQ + srcH)) {
          srcQ = srcQ
            .replace(/^[\s\S]*?(?=\*\*Required:\*\*|Required:|REQUIRED)/i, "")
            .replace(/^Lamiokor[\s\S]*?(?=\n\s*Required|\n\s*\*\*Required)/i, "")
            .trim();
          // If still has Lamiokor, cut until Required HTML
          if (/Lamiokor/i.test(srcH)) {
            const req = srcH.search(/Required:/i);
            if (req > 0) srcH = srcH.slice(req);
            else {
              // strip leading paragraphs containing scenario
              srcH = srcH.replace(/^[\s\S]*?(?=<p[^>]*>\s*(?:<strong>)?Required)/i, "");
            }
          }
          // If Required was removed entirely, keep a minimal required from original tail
          if (!/Required/i.test(srcQ + srcH)) {
            // leave as-is after best-effort strip of Lamiokor block only
            srcQ = String(src.question || "").replace(/Lamiokor and Zenator[\s\S]*?(?=\n\nRequired|\nRequired|\*\*Required)/i, "").trim();
            srcH = String(src.questionHtml || "").replace(/Lamiokor and Zenator[\s\S]*?(?=<p[^>]*>\s*(?:<strong>)?Required|Required:)/i, "");
          }
        }

        if (!/Lamiokor/i.test(dstQ + dstH)) {
          dstQ = `${scenarioPlain}\n\n${dstQ}`.trim();
          // insert HTML before Required if possible
          if (/Required/i.test(dstH)) {
            dstH = dstH.replace(/(<p[^>]*>\s*(?:<strong>)?Required)/i, `${scenarioHtml}\n$1`);
          } else {
            dstH = `${scenarioHtml}\n${dstH}`;
          }
        }

        if (!dry) {
          await setItemFields(items, srcId, {
            question: srcQ,
            questionHtml: sanitizeQuestionHtml(srcH),
          });
          await setItemFields(items, dstId, {
            question: dstQ,
            questionHtml: sanitizeQuestionHtml(dstH),
          });
        }
        stats.passagesUpdated++;
        log.push({ passage: "Lamiokor", status: "moved_to_1a" });
      }
    }
  }

  // 2) Goodwill workings: 5(a)i -> 5(a)ii
  {
    const p = passages.find((x) => /Goodwill Calculation/i.test(x.title || ""));
    const srcId = "6ab1f3d752006bd778857c14";
    const dstId = "6ab1f3d752006bd778857c15";
    const src = await items.findOne({ _id: new mongoose.Types.ObjectId(srcId) });
    const dst = await items.findOne({ _id: new mongoose.Types.ObjectId(dstId) });
    if (src && dst && p) {
      const blockHtml = contentToHtml(String(p.content || ""));
      const blockPlain = htmlToPlainText(blockHtml) || String(p.content || "");
      let srcA = String(src.answer || "");
      let srcH = String(src.answerHtml || "");
      // remove workings from src
      srcA = srcA.replace(/\n?Workings:[\s\S]*$/i, "").replace(/\n?\*\*Workings:\*\*[\s\S]*$/i, "").trim();
      srcH = srcH.replace(/<p[^>]*>\s*(?:<strong>)?Workings:?[\s\S]*$/i, "").trim();
      // also remove if "Workings" appears mid
      if (/Workings/i.test(srcH)) {
        const idx = srcH.search(/>\s*(?:<strong>)?Workings/i);
        if (idx > 0) {
          const cut = srcH.lastIndexOf("<p", idx);
          if (cut >= 0) srcH = srcH.slice(0, cut).trim();
        }
      }

      let dstA = String(dst.answer || "");
      let dstH = String(dst.answerHtml || "");
      if (!/Goodwill Calculation|Goodwill Account/i.test(dstA + dstH)) {
        dstA = `${dstA}\n\n${blockPlain}`.trim();
        dstH = `${dstH}\n${blockHtml}`.trim();
      }
      if (!dry) {
        await setItemFields(items, srcId, {
          answer: srcA,
          answerHtml: sanitizeQuestionHtml(srcH),
        });
        await setItemFields(items, dstId, {
          answer: dstA,
          answerHtml: sanitizeQuestionHtml(dstH),
        });
      }
      stats.passagesUpdated++;
      log.push({ passage: "Goodwill workings", status: "moved_to_5aii" });
    }
  }

  // 3) Audit methods merge into 4(b)ii; clear invented iii/iv content
  {
    const p = passages.find((x) => /Appropriate Audit Methods/i.test(x.title || ""));
    const mainId = "6ab1f2c852006bd778856709";
    const iiiId = "6ab1f2c852006bd77885670a";
    // find iv if exists - from where text
    const where = p?.where || "";
    const ivMatch = where.match(/6ab1f2c852006bd77885670[0-9a-f]/gi);
    const main = await items.findOne({ _id: new mongoose.Types.ObjectId(mainId) });
    if (p && main) {
      const html = contentToHtml(String(p.content || ""));
      const plain = htmlToPlainText(html) || String(p.content || "");
      if (!dry) {
        await setItemFields(items, mainId, {
          answer: plain,
          answerHtml: html,
        });
      }
      // Clear sibling invented parts if present
      const siblings = await items
        .find({
          paper: main.paper,
          number: { $in: ["4(b)iii", "4(b)(iii)", "4(b)iii)", "4(b)iv", "4(b)(iv)", "4(b)iv)"] },
        })
        .toArray();
      // also try consecutive ids
      for (const sid of [iiiId, "6ab1f2c852006bd77885670b"]) {
        const sib = await items.findOne({ _id: new mongoose.Types.ObjectId(sid) });
        if (!sib) continue;
        if (!dry) {
          await setItemFields(items, sid, {
            answer: "",
            answerHtml: "",
            // keep notes; mark answer empty with pointer
          });
        }
        log.push({ passage: "Audit methods", cleared: sid, number: sib.number });
      }
      for (const sib of siblings) {
        if (String(sib._id) === mainId) continue;
        if (!dry) {
          await setItemFields(items, String(sib._id), { answer: "", answerHtml: "" });
        }
      }
      stats.passagesUpdated++;
      log.push({ passage: "Audit methods", status: "merged_into_4bii" });
    }
  }

  // 4) CAPM/WACC workings: remove from 2(a)i, put on 2(a)iii
  {
    const p = passages.find((x) => /Cost of Capital Using CAPM/i.test(x.title || ""));
    const srcId = "6ab21d3052006bd77885d28a";
    const dstId = "6ab21d3052006bd77885d28c";
    const src = await items.findOne({ _id: new mongoose.Types.ObjectId(srcId) });
    const dst = await items.findOne({ _id: new mongoose.Types.ObjectId(dstId) });
    if (p && src && dst) {
      let srcA = String(src.answer || "");
      let srcH = String(src.answerHtml || "");
      // delete from Workings heading to end
      srcA = srcA.replace(/\n?\*?\*?Workings\*?\*?[\s\S]*$/i, "").trim();
      if (/Workings/i.test(srcH)) {
        const idx = srcH.search(/(?:<strong>)?Workings|<u>Workings|Workings<\/u>/i);
        if (idx >= 0) {
          const cut = srcH.lastIndexOf("<p", idx);
          srcH = (cut >= 0 ? srcH.slice(0, cut) : srcH.slice(0, idx)).trim();
        }
      }
      const html = contentToHtml(String(p.content || ""));
      const plain = htmlToPlainText(html) || String(p.content || "");
      if (!dry) {
        await setItemFields(items, srcId, {
          answer: srcA,
          answerHtml: sanitizeQuestionHtml(srcH),
        });
        await setItemFields(items, dstId, {
          answer: plain,
          answerHtml: html,
        });
      }
      stats.passagesUpdated++;
      log.push({ passage: "CAPM/WACC", status: "moved_to_2aiii" });
    }
  }

  // ---------- OTHER ----------
  // U1771 on-line hyphen + U1772 stem from passage
  {
    const stemPassage = passages.find((x) => x.id === "6ab1f3a952006bd778857868_P1" || x.paperId === "6ab1f3a952006bd778857868");
    const itemId = "6ab1f45052006bd778858059";
    const item = await items.findOne({ _id: new mongoose.Types.ObjectId(itemId) });
    if (item && stemPassage) {
      let q = String(item.question || "");
      let h = String(item.questionHtml || "");
      const stemHtml = contentToHtml(String(stemPassage.content || ""));
      const stemPlain = htmlToPlainText(stemHtml) || String(stemPassage.content || "");
      if (!/on-line shopping by December,\s*2015/i.test(q + h) && /online shopping by December/i.test(q + h)) {
        q = q.replace(/online shopping by December,\s*2015/gi, "on-line shopping by December, 2015.");
        h = h.replace(/online shopping by December,\s*2015/gi, "on-line shopping by December, 2015.");
      }
      // Ensure stem present at start
      const marker = stemPlain.slice(0, 40);
      if (marker && !q.includes(marker.slice(0, 30))) {
        q = `${stemPlain}\n\n${q}`.trim();
        h = `${stemHtml}\n${h}`;
      }
      // force on-line in notes area if present in stem content
      q = q.replace(/online shopping by December,\s*2015\.?/gi, "on-line shopping by December, 2015.");
      h = h.replace(/online shopping by December,\s*2015\.?/gi, "on-line shopping by December, 2015.");
      if (!dry) {
        await setItemFields(items, itemId, {
          question: q,
          questionHtml: sanitizeQuestionHtml(h),
        });
      }
      stats.otherUpdated++;
      log.push({ ref: "U1771/U1772", status: "stem_online_applied" });
    }
  }

  // U2b-036: empty first header cell in tax table
  {
    const r = paperDetails.find((x) => x.ref === "U2b-036");
    if (r?.paperId) {
      const paperItems = await items.find({ paper: new mongoose.Types.ObjectId(r.paperId) }).toArray();
      for (const it of paperItems) {
        for (const [hk, pk] of [
          ["questionHtml", "question"],
          ["answerHtml", "answer"],
          ["answerNotesHtml", "answerNotes"],
        ] as const) {
          let html = String((it as any)[hk] || "");
          if (!/Chargeable Income/i.test(html)) continue;
          // Fix header row missing leading empty th/td
          const before = html;
          html = html.replace(
            /(<tr>\s*)(<(?:th|td)[^>]*>\s*Chargeable Income GH.)/i,
            "$1<th></th>$2"
          );
          // plain copy pipe header
          let plain = String((it as any)[pk] || "");
          if (
            /Chargeable Income GH.\s*\|\s*Rate\s*%/i.test(plain) &&
            !/^\s*\|\s*Chargeable Income/m.test(plain)
          ) {
            plain = plain.replace(
              /Chargeable Income GH.\s*\|\s*Rate\s*%\s*\|\s*Tax Payable/i,
              "| Chargeable Income GH¢ | Rate % | Tax Payable"
            );
          }
          if (html !== before || plain !== String((it as any)[pk] || "")) {
            if (!dry) {
              await setItemFields(items, String(it._id), { [hk]: html, [pk]: plain });
            }
            stats.otherUpdated++;
            log.push({ ref: "U2b-036", id: String(it._id), status: "header_cell_fixed" });
          }
        }
      }
    }
  }

  // U0632 suggestion: add Applicable Tax Rate table to paper background if missing
  {
    const r = paperDetails.find((x) => x.ref === "U0632");
    if (r?.paperId && r.changeTo) {
      const paper = await papers.findOne({ _id: new mongoose.Types.ObjectId(r.paperId) });
      if (paper) {
        const html = String(paper.backgroundHtml || "");
        if (!/Applicable Tax Rate/i.test(html + String(paper.backgroundText || ""))) {
          const tableHtml = contentToHtml(`**Applicable Tax Rate**\n\n${r.changeTo}`);
          const next = (html ? html + "\n" : "") + tableHtml;
          if (!dry) {
            await papers.updateOne(
              { _id: paper._id },
              {
                $set: {
                  backgroundHtml: sanitizeQuestionHtml(next),
                  backgroundText: htmlToPlainText(next),
                  hasBackground: true,
                  updatedAt: new Date(),
                },
              }
            );
          }
          stats.otherUpdated++;
          log.push({ ref: "U0632", status: "tax_table_added_to_background" });
        } else {
          log.push({ ref: "U0632", status: "already" });
        }
      }
    }
  }

  const out = path.join(PACK, "marks_passages_edge_log.json");
  fs.writeFileSync(out, JSON.stringify({ stats, dry, log }, null, 2));
  console.log(JSON.stringify({ stats, dry, logCount: log.length, out }, null, 2));
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
