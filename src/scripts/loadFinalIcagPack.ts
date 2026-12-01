/**
 * Load FINAL - ICAG_past_questions_final_2026-11-30 exactly as README_FOR_DEVELOPER.txt.
 *
 * Usage: npx tsx src/scripts/loadFinalIcagPack.ts
 */
import * as dotenv from "dotenv";
import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";
import mongoose from "mongoose";
import { EJSON } from "bson";

dotenv.config();

const PACK = path.resolve(
  process.cwd(),
  "../FINAL - ICAG_past_questions_final_2026-11-30"
);

function run(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 200,
  });
  if (r.status !== 0) {
    console.error(`FAIL ${cmd}`, (r.stderr || r.stdout || "").slice(0, 3000));
    process.exit(r.status || 1);
  }
  if (r.stderr) process.stderr.write(r.stderr.slice(-800));
  return r;
}

function oid(v: unknown): string {
  if (!v) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object" && v && "$oid" in (v as object)) {
    return String((v as { $oid: string }).$oid);
  }
  return String(v);
}

async function main() {
  const dbUrl = process.env.DB_URL;
  if (!dbUrl) throw new Error("DB_URL missing");

  let dbName = "msldb";
  try {
    dbName = new URL(dbUrl).pathname.replace(/^\//, "").split("?")[0] || dbName;
  } catch {}

  const itemsFile = path.join(PACK, "pastquestionitems.json");
  const insightsFile = path.join(PACK, "pastquestioninsights.json");
  const papersFile = path.join(PACK, "pastquestionpapers_update.json");
  const deletedFile = path.join(PACK, "deleted_item_ids.json");

  for (const f of [itemsFile, insightsFile, papersFile, deletedFile]) {
    if (!fs.existsSync(f)) throw new Error(`Missing ${f}`);
  }

  console.log("1) Replace pastquestionitems (drop + import)…");
  run("mongoimport", [
    `--uri=${dbUrl}`,
    `--db=${dbName}`,
    "--collection=pastquestionitems",
    `--file=${itemsFile}`,
    "--jsonArray",
    "--drop",
  ]);

  console.log("2) Replace pastquestioninsights (drop + import)…");
  run("mongoimport", [
    `--uri=${dbUrl}`,
    `--db=${dbName}`,
    "--collection=pastquestioninsights",
    `--file=${insightsFile}`,
    "--jsonArray",
    "--drop",
  ]);

  console.log("3) Patch papers (listed fields only)…");
  await mongoose.connect(dbUrl);
  const db = mongoose.connection.db!;
  const papersCol = db.collection("pastquestionpapers");
  const itemsCol = db.collection("pastquestionitems");
  const insightsCol = db.collection("pastquestioninsights");

  const paperUpdates = EJSON.parse(
    fs.readFileSync(papersFile, "utf8"),
    { relaxed: false }
  ) as Array<Record<string, unknown>>;
  const deletedIds = JSON.parse(fs.readFileSync(deletedFile, "utf8")) as string[];

  let papersPatched = 0;
  for (const row of paperUpdates) {
    const id = oid(row._id);
    if (!/^[0-9a-f]{24}$/i.test(id)) {
      console.warn("skip paper row without id", row);
      continue;
    }
    const set: Record<string, unknown> = { updatedAt: new Date() };
    for (const key of [
      "backgroundHtml",
      "backgroundText",
      "hasBackground",
      "questionCount",
    ] as const) {
      if (Object.prototype.hasOwnProperty.call(row, key)) {
        set[key] = row[key];
      }
    }
    const res = await papersCol.updateOne(
      { _id: new mongoose.Types.ObjectId(id) },
      { $set: set }
    );
    if (res.matchedCount) papersPatched++;
    else console.warn("paper not found", id);
  }

  const itemCount = await itemsCol.countDocuments();
  const insightCount = await insightsCol.countDocuments();
  const paperCount = await papersCol.countDocuments();

  // Confirm deleted ids are gone
  let deletedStillPresent = 0;
  for (const id of deletedIds) {
    const found = await itemsCol.findOne({
      _id: new mongoose.Types.ObjectId(id),
    });
    if (found) deletedStillPresent++;
  }

  // Collect affected paper ids for vector rebuild
  const affected = new Set<string>();
  for (const row of paperUpdates) affected.add(oid(row._id));
  const newItems = await itemsCol
    .find({
      _id: {
        $gte: mongoose.Types.ObjectId.createFromTime(
          Math.floor(new Date("2026-11-30T00:00:00Z").getTime() / 1000)
        ),
      },
    })
    .project({ paper: 1 })
    .toArray();
  for (const it of newItems) if (it.paper) affected.add(String(it.paper));

  const summary = {
    itemCount,
    insightCount,
    paperCount,
    papersPatched,
    expectedItems: 5904,
    expectedInsights: 354,
    expectedPapers: 353,
    deletedIdsGone: deletedStillPresent === 0,
    deletedStillPresent,
    affectedPapersForVectors: affected.size,
  };
  console.log("VERIFY", JSON.stringify(summary, null, 2));

  if (itemCount !== 5904 || insightCount !== 354 || paperCount !== 353) {
    console.error("Count mismatch — investigate before vector rebuild");
  }

  fs.writeFileSync(
    path.join(PACK, "load_live_result.json"),
    JSON.stringify(
      {
        loadedAt: new Date().toISOString(),
        summary,
        affectedPaperIds: [...affected],
      },
      null,
      2
    )
  );

  await mongoose.disconnect();
  console.log("Mongo load complete.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
