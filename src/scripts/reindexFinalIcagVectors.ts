/**
 * Rebuild Qdrant vectors for papers touched by the final ICAG pack load.
 */
import "dotenv/config";
import * as fs from "fs";
import * as path from "path";
import mongoose from "mongoose";
import { v4 as uuidv4 } from "uuid";
import {
  buildPointVector,
  chunkText,
  embedText,
  ensurePayloadIndexesForGeminiCollection,
  ensureQdrantCollection,
  handleQdrantOperation,
  qdrant,
  resolveVectorFormat,
} from "../Features/geminiAi/controllers/geminiAi.shared";
import {
  deletePastQuestionVectors,
  PAST_QUESTION_COLLECTION_NAME,
} from "../Features/pastQuestion/controllers/pastQuestion.service";

const PACK = path.resolve(
  process.cwd(),
  "../FINAL - ICAG_past_questions_final_2026-11-30"
);

async function upsertPaperVectors(paper: any, items: any[]) {
  await ensureQdrantCollection(PAST_QUESTION_COLLECTION_NAME);
  await ensurePayloadIndexesForGeminiCollection(PAST_QUESTION_COLLECTION_NAME);
  const format = await resolveVectorFormat(PAST_QUESTION_COLLECTION_NAME);
  const points: any[] = [];
  const texts: { text: string; questionId?: string }[] = [];

  for (const item of items) {
    const blob = [
      `Question ${item.number || ""}`.trim(),
      item.question,
      item.answer ? `Suggested solution:\n${item.answer}` : "",
      item.answerNotes ? `Notes:\n${item.answerNotes}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    texts.push({ text: blob, questionId: String(item._id) });
  }
  if (paper.backgroundText) {
    texts.push({
      text: `Case study / pre-seen material:\n${paper.backgroundText}`,
    });
  } else if (paper.extractedText) {
    texts.push({ text: paper.extractedText });
  }

  for (const entry of texts) {
    const chunks = chunkText(entry.text, 400);
    for (const chunk of chunks) {
      if (!chunk.trim()) continue;
      const vector = await embedText(chunk);
      points.push({
        id: uuidv4(),
        vector: buildPointVector(vector, format),
        payload: {
          text: chunk,
          sourceType: "past-question",
          paperId: String(paper._id),
          questionId: entry.questionId || "",
          paperCode: String(paper.paperCode || ""),
          categoryId: String(paper.categoryId),
          level: String(paper.level || ""),
          year: paper.year,
          s3Key: paper.fileKey,
        },
      });
    }
  }

  const batchSize = 10;
  for (let i = 0; i < points.length; i += batchSize) {
    const batch = points.slice(i, i + batchSize);
    await handleQdrantOperation(
      async () =>
        qdrant.upsert(PAST_QUESTION_COLLECTION_NAME, {
          wait: true,
          points: batch,
        }),
      "past question qdrant upsert"
    );
  }
  return points.length;
}

async function main() {
  const resultPath = path.join(PACK, "load_live_result.json");
  const loadResult = JSON.parse(fs.readFileSync(resultPath, "utf8")) as {
    affectedPaperIds: string[];
  };
  const paperIds = loadResult.affectedPaperIds || [];
  console.log(`Reindexing ${paperIds.length} papers…`);

  await mongoose.connect(process.env.DB_URL as string);
  const db = mongoose.connection.db!;
  const papers = db.collection("pastquestionpapers");
  const items = db.collection("pastquestionitems");

  let ok = 0;
  let failed = 0;
  const errors: Array<{ id: string; error: string }> = [];

  for (let i = 0; i < paperIds.length; i++) {
    const id = paperIds[i];
    try {
      const paper = await papers.findOne({
        _id: new mongoose.Types.ObjectId(id),
      });
      if (!paper) {
        failed++;
        errors.push({ id, error: "paper_missing" });
        continue;
      }
      const paperItems = await items
        .find({ paper: paper._id })
        .sort({ order: 1, number: 1 })
        .toArray();
      await deletePastQuestionVectors(id);
      const points = await upsertPaperVectors(paper, paperItems);
      ok++;
      console.log(`[${i + 1}/${paperIds.length}] ${id} items=${paperItems.length} points=${points}`);
    } catch (e: any) {
      failed++;
      errors.push({ id, error: e?.message || String(e) });
      console.error(`[${i + 1}/${paperIds.length}] FAIL ${id}`, e?.message || e);
    }
  }

  const out = { ok, failed, errors };
  fs.writeFileSync(
    path.join(PACK, "reindex_live_result.json"),
    JSON.stringify(out, null, 2)
  );
  console.log(JSON.stringify(out, null, 2));
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
