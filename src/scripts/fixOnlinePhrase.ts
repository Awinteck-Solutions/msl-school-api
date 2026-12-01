import * as dotenv from "dotenv";
import mongoose from "mongoose";
import { sanitizeQuestionHtml } from "../Features/pastQuestion/controllers/pastQuestionFormat";

dotenv.config();

async function main() {
  await mongoose.connect(process.env.DB_URL as string);
  const items = mongoose.connection.db!.collection("pastquestionitems");
  const itemId = "6ab1f45052006bd778858059";
  const item = await items.findOne({ _id: new mongoose.Types.ObjectId(itemId) });
  if (!item) throw new Error("item missing");

  let q = String(item.question || "");
  let h = String(item.questionHtml || "");
  console.log(
    "before context",
    JSON.stringify(q.slice(Math.max(0, q.toLowerCase().indexOf("on-line shopping") - 40), q.toLowerCase().indexOf("on-line shopping") + 100))
  );

  const fixBody = (body: string) => {
    let b = body.replace(/online shopping/gi, "on-line shopping");
    if (!/on-line shopping by December,\s*2015/i.test(b)) {
      if (/on-line shopping/i.test(b)) {
        b = b.replace(/on-line shopping[^\n<]*/i, "on-line shopping by December, 2015.");
      } else {
        b = ` on-line shopping by December, 2015.\n${b}`;
      }
    }
    return b;
  };

  if (!/on-line shopping by December,\s*2015/i.test(q)) {
    if (/1\s*\(i\)/i.test(q)) {
      q = q.replace(
        /(1\s*\(i\)[\s:\-]*)([\s\S]*?)(?=\n\s*1\s*\(ii\)|\n\s*2\s*\(|\n\s*Note\s*2|$)/i,
        (_full, label: string, body: string) => label + fixBody(body)
      );
    } else {
      q = q.replace(/on-line shopping[^\n]*/i, "on-line shopping by December, 2015.");
    }
  }

  h = h.replace(/online shopping/gi, "on-line shopping");
  if (!/on-line shopping by December,\s*2015/i.test(h)) {
    if (/1\s*\(i\)/i.test(h)) {
      h = h.replace(
        /(1\s*\(i\)[\s:\-]*)([\s\S]*?)(?=1\s*\(ii\)|Note\s*2|$)/i,
        (_full, label: string, body: string) => label + fixBody(body)
      );
    } else {
      h = h.replace(/on-line shopping[^<]*/i, "on-line shopping by December, 2015.");
    }
  }

  await items.updateOne(
    { _id: item._id },
    {
      $set: {
        question: q,
        questionHtml: sanitizeQuestionHtml(h),
        updatedAt: new Date(),
      },
    }
  );

  const verify = await items.findOne(
    { _id: item._id },
    { projection: { question: 1 } }
  );
  const text = String(verify?.question || "");
  console.log("ok", /on-line shopping by December,\s*2015/i.test(text));
  const i = text.toLowerCase().indexOf("on-line shopping by december");
  console.log("after context", JSON.stringify(text.slice(Math.max(0, i - 20), i + 80)));
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
