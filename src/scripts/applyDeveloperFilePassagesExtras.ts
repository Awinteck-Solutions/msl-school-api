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

function figureHtml(file: string) {
  const base = path.basename(file);
  return `<figure><img src="${BASE}/past-questions/figures/${base}" alt="Exhibit" style="max-width:100%;height:auto"/><figcaption>Exhibit</figcaption></figure>`;
}

function escapeHtml(s: string) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function contentToHtml(raw: string) {
  return String(raw || "")
    .split(/\n{2,}/)
    .map((p) => {
      const body = escapeHtml(p)
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\n/g, "<br/>");
      return `<p>${body}</p>`;
    })
    .join("\n");
}

function htmlToPlain(html: string) {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function main() {
  const passages = loadJson<any[]>("passages.json");
  const left = loadJson<any[]>("pass3_still.json");
  const changes = loadJson<any[]>("changes.json");
  const byRef = new Map(changes.map((c) => [c.ref, c]));

  await mongoose.connect(process.env.DB_URL!);
  const papers = mongoose.connection.db!.collection("pastquestionpapers");
  const items = mongoose.connection.db!.collection("pastquestionitems");

  let passageImg = 0;
  let passageText = 0;
  let passageSkip = 0;

  for (const p of passages) {
    if (!/^[0-9a-f]{24}$/i.test(String(p.paperId || ""))) {
      passageSkip++;
      continue;
    }
    const paper = await papers.findOne({
      _id: new mongoose.Types.ObjectId(p.paperId),
    });
    if (!paper) {
      passageSkip++;
      continue;
    }
    let html = String(paper.backgroundHtml || "");
    const content = String(p.content || "");
    const images: string[] = [];
    for (const m of String(p.imagesNeeded || "").matchAll(/([\w-]+\.png)/gi)) {
      images.push(m[1]);
    }
    for (const m of content.matchAll(/\[IMAGE:\s*([^\]]+)\]/gi)) {
      images.push(path.basename(m[1].trim()));
    }

    if (images.length) {
      let changed = false;
      for (const name of images) {
        if (html.includes(name)) continue;
        const block = figureHtml(name);
        if (/<figure>/i.test(html) && /Wrong|replace/i.test(p.verdict + p.where)) {
          html = html.replace(/<figure>[\s\S]*?<\/figure>/i, block);
        } else {
          html += "\n" + block;
        }
        changed = true;
      }
      if (changed) {
        await papers.updateOne(
          { _id: paper._id },
          {
            $set: {
              backgroundHtml: html,
              backgroundText: htmlToPlain(html) || paper.backgroundText,
              hasBackground: true,
              updatedAt: new Date(),
            },
          }
        );
        passageImg++;
      }
    } else if (
      content.length > 80 &&
      content.length < 30000 &&
      /Gap/i.test(p.verdict)
    ) {
      const bgLen = String(paper.backgroundText || "").length;
      if (bgLen < 200) {
        await papers.updateOne(
          { _id: paper._id },
          {
            $set: {
              backgroundHtml: contentToHtml(content),
              backgroundText: content,
              hasBackground: true,
              updatedAt: new Date(),
            },
          }
        );
        passageText++;
      } else {
        passageSkip++;
      }
    } else {
      passageSkip++;
    }
  }

  let more = 0;
  const stillLeft: any[] = [];
  for (const s of left) {
    const row = byRef.get(s.ref);
    if (!row) continue;
    const field = String(s.field || "");
    const map = field.startsWith("answerNotes")
      ? { p: "answerNotes", h: "answerNotesHtml" }
      : field.startsWith("answer")
        ? { p: "answer", h: "answerHtml" }
        : field.startsWith("question")
          ? { p: "question", h: "questionHtml" }
          : null;
    if (!map) {
      stillLeft.push(s);
      continue;
    }
    const item = await items.findOne({
      _id: new mongoose.Types.ObjectId(s.itemId),
    });
    if (!item) continue;
    const instr = String(row.instruction || "");
    const changeTo = String(row.changeTo || "");
    const plain = String((item as any)[map.p] || "");
    const html = String((item as any)[map.h] || "");
    const marks = [
      ...changeTo.matchAll(/\((\d+\s*marks?|Total:\s*\d+\s*marks?)\)/gi),
    ].map((m) => m[0]);

    if (/Insert.*marks|Append.*marks|mark line/i.test(instr) && marks.length) {
      const missing = marks.filter((m) => !plain.includes(m) && !html.includes(m));
      if (missing.length) {
        await items.updateOne(
          { _id: item._id },
          {
            $set: {
              [map.p]: plain + "\n" + missing.join("\n"),
              [map.h]:
                html + "\n" + missing.map((m) => `<p>${m}</p>`).join("\n"),
              updatedAt: new Date(),
            },
          }
        );
        more++;
        continue;
      }
    }

    if (
      /at the start|before the heading|Insert the label|Insert the part label/i.test(
        instr
      )
    ) {
      const label = changeTo
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)[0];
      if (
        label &&
        label.length < 40 &&
        !plain.startsWith(label) &&
        !html.includes(label)
      ) {
        await items.updateOne(
          { _id: item._id },
          {
            $set: {
              [map.p]: label + "\n\n" + plain,
              [map.h]: `<p>${escapeHtml(label)}</p>\n` + html,
              updatedAt: new Date(),
            },
          }
        );
        more++;
        continue;
      }
    }
    stillLeft.push(s);
  }

  // image link audit
  const imgs = fs
    .readdirSync(path.resolve(process.cwd(), "../developer_file/images"))
    .filter((f) => /\.png$/i.test(f));
  const byId = new Map<string, string[]>();
  for (const f of imgs) {
    const id = f.split("_")[0];
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id)!.push(f);
  }
  let linked = 0;
  let unlinked = 0;
  for (const [id, files] of byId) {
    const paper = await papers.findOne(
      { _id: new mongoose.Types.ObjectId(id) },
      { projection: { backgroundHtml: 1 } }
    );
    if (paper) {
      if (files.every((f) => String(paper.backgroundHtml || "").includes(f))) linked++;
      else unlinked++;
      continue;
    }
    const item = await items.findOne({ _id: new mongoose.Types.ObjectId(id) });
    if (!item) {
      unlinked++;
      continue;
    }
    const allHtml = `${(item as any).questionHtml || ""}\n${
      (item as any).answerHtml || ""
    }\n${(item as any).answerNotesHtml || ""}`;
    if (files.every((f) => allHtml.includes(f))) linked++;
    else unlinked++;
  }

  fs.writeFileSync(
    path.join(PACK, "pass4_still.json"),
    JSON.stringify(stillLeft, null, 2)
  );
  console.log(
    JSON.stringify(
      {
        passageImg,
        passageText,
        passageSkip,
        moreMarksLabels: more,
        stillLeft: stillLeft.length,
        imageGroupsLinked: linked,
        imageGroupsUnlinked: unlinked,
      },
      null,
      2
    )
  );
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await mongoose.disconnect();
  } catch {}
  process.exit(1);
});
