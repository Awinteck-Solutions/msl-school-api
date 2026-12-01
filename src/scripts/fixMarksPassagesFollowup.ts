import * as dotenv from "dotenv";
import * as fs from "fs";
import mongoose from "mongoose";
import { sanitizeQuestionHtml } from "../Features/pastQuestion/controllers/pastQuestionFormat";

dotenv.config();

function appendMarks(plain: string, html: string, marks: string) {
  const re = new RegExp(
    marks.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*"),
    "i"
  );
  if (re.test(plain + html)) return { plain, html, changed: false };
  return {
    plain: plain.replace(/\s*$/, "") + "\n" + marks,
    html: /<\/p>\s*$/i.test(html)
      ? html.replace(/<\/p>\s*$/i, `<br/>${marks}</p>`)
      : html
        ? `${html}<p>${marks}</p>`
        : `<p>${marks}</p>`,
    changed: true,
  };
}

function normNum(n: unknown) {
  return String(n || "").replace(/\s+/g, "").toLowerCase();
}

async function main() {
  await mongoose.connect(process.env.DB_URL as string);
  const items = mongoose.connection.db!.collection("pastquestionitems");
  const results: Array<Record<string, unknown>> = [];

  // Lamiokor: strip scenario from 1(b)
  const srcId = "6ab1f35352006bd778857161";
  const dstId = "6ab1f35352006bd778857160";
  const src = await items.findOne({ _id: new mongoose.Types.ObjectId(srcId) });
  let srcQ = String(src?.question || "");
  let srcH = String(src?.questionHtml || "");
  if (/Lamiokor/i.test(srcQ)) {
    const idx = srcQ.search(/Required\s*:/i);
    srcQ = idx >= 0 ? srcQ.slice(idx).trim() : srcQ.replace(/Lamiokor[\s\S]*/i, "").trim();
  }
  if (/Lamiokor/i.test(srcH)) {
    const m = srcH.search(/Required\s*:/i);
    if (m >= 0) {
      const cut = srcH.lastIndexOf("<", m);
      srcH = srcH.slice(cut >= 0 ? cut : m);
    } else {
      srcH = srcH.replace(
        /^[\s\S]*?Lamiokor[\s\S]*?(?=<p[^>]*>\s*(?:<strong>)?Required)/i,
        ""
      );
    }
  }
  await items.updateOne(
    { _id: new mongoose.Types.ObjectId(srcId) },
    {
      $set: {
        question: srcQ,
        questionHtml: sanitizeQuestionHtml(srcH),
        updatedAt: new Date(),
      },
    }
  );
  const a = await items.findOne(
    { _id: new mongoose.Types.ObjectId(dstId) },
    { projection: { question: 1 } }
  );
  const b = await items.findOne(
    { _id: new mongoose.Types.ObjectId(srcId) },
    { projection: { question: 1 } }
  );
  results.push({
    lamiokor: {
      aHas: /Lamiokor/i.test(String(a?.question || "")),
      bHas: /Lamiokor/i.test(String(b?.question || "")),
      bHead: String(b?.question || "").slice(0, 140),
    },
  });

  const pd = JSON.parse(
    fs.readFileSync("../developer_file/_apply_pack/paper_details.json", "utf8")
  ) as Array<{ ref: string; paperId?: string }>;

  async function applyByNumbers(
    paperId: string,
    assignments: Array<{ number: string; marks: string; alsoAnswer?: boolean }>
  ) {
    const paperItems = await items
      .find({ paper: new mongoose.Types.ObjectId(paperId) })
      .toArray();
    results.push({ paperId, nums: paperItems.map((i) => i.number) });
    const seen = new Set<string>();
    for (const asg of assignments) {
      const item = paperItems.find((it) => {
        const n = normNum(it.number);
        const t = normNum(asg.number);
        const ns = n.replace(/[()]/g, "");
        const ts = t.replace(/[()]/g, "");
        return n === t || ns === ts;
      });
      if (!item) continue;
      const dedupe = `${String(item._id)}|${asg.marks}|${asg.alsoAnswer ? "A" : "Q"}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      const set: Record<string, unknown> = { updatedAt: new Date() };
      const q = appendMarks(
        String(item.question || ""),
        String(item.questionHtml || ""),
        asg.marks
      );
      if (q.changed) {
        set.question = q.plain;
        set.questionHtml = q.html;
      }
      if (asg.alsoAnswer) {
        const ans = appendMarks(
          String(item.answer || ""),
          String(item.answerHtml || ""),
          asg.marks
        );
        if (ans.changed) {
          set.answer = ans.plain;
          set.answerHtml = ans.html;
        }
      }
      if (Object.keys(set).length > 1) {
        await items.updateOne({ _id: item._id }, { $set: set });
        results.push({
          updated: item.number,
          marks: asg.marks,
          alsoAnswer: !!asg.alsoAnswer,
        });
      } else {
        results.push({ already: item.number, marks: asg.marks });
      }
    }
  }

  const u0871 = pd.find((r) => r.ref === "U0871");
  const u0889 = pd.find((r) => r.ref === "U0889");
  if (u0871?.paperId) {
    await applyByNumbers(u0871.paperId, [
      { number: "3(a)(i)", marks: "(3 marks)" },
      { number: "3(a)i", marks: "(3 marks)" },
      { number: "3(a)(ii)", marks: "(3 marks)" },
      { number: "3(a)ii", marks: "(3 marks)" },
      { number: "3(a)(iii)", marks: "(4 marks)" },
      { number: "3(a)iii", marks: "(4 marks)" },
      { number: "3(b)(i)", marks: "(5 marks)" },
      { number: "3(b)i", marks: "(5 marks)" },
      { number: "3(b)(ii)", marks: "(5 marks)" },
      { number: "3(b)ii", marks: "(5 marks)" },
    ]);
  }
  if (u0889?.paperId) {
    await applyByNumbers(u0889.paperId, [
      { number: "3(a)", marks: "(8 marks)" },
      { number: "3(b)", marks: "(4 marks)", alsoAnswer: true },
      { number: "3(c)", marks: "(4 marks)", alsoAnswer: true },
      { number: "3(d)", marks: "(4 marks)", alsoAnswer: true },
    ]);
  }

  // on-line hyphenation
  const itemId = "6ab1f45052006bd778858059";
  const item = await items.findOne({ _id: new mongoose.Types.ObjectId(itemId) });
  let q = String(item?.question || "");
  let h = String(item?.questionHtml || "");
  const beforeHits = [...q.matchAll(/on[- ]?line[^\n.]{0,60}/gi)].map((m) => m[0]);
  q = q
    .replace(/online shopping/gi, "on-line shopping")
    .replace(/on line shopping/gi, "on-line shopping")
    .replace(
      /on-line shopping by December\s*,?\s*2015\.?/gi,
      "on-line shopping by December, 2015."
    );
  h = h
    .replace(/online shopping/gi, "on-line shopping")
    .replace(/on line shopping/gi, "on-line shopping")
    .replace(
      /on-line shopping by December\s*,?\s*2015\.?/gi,
      "on-line shopping by December, 2015."
    );
  await items.updateOne(
    { _id: new mongoose.Types.ObjectId(itemId) },
    {
      $set: {
        question: q,
        questionHtml: sanitizeQuestionHtml(h),
        updatedAt: new Date(),
      },
    }
  );
  const item2 = await items.findOne(
    { _id: new mongoose.Types.ObjectId(itemId) },
    { projection: { question: 1 } }
  );
  results.push({
    online: {
      beforeHits,
      after: /on-line shopping by December,\s*2015/i.test(String(item2?.question || "")),
      afterHits: [
        ...String(item2?.question || "").matchAll(/on[- ]?line[^\n.]{0,60}/gi),
      ].map((m) => m[0]),
      hasShopping: /shopping/i.test(String(item2?.question || "")),
    },
  });

  console.log(JSON.stringify(results, null, 2));
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
