import { env, readDatabaseEnv } from "../config/env.js";
import { closeDatabase, getDatabase } from "./client.js";
import { prepareCollections, seedCategories } from "./setup.js";

export async function runCommand(work: (connection: Awaited<ReturnType<typeof getDatabase>>) => Promise<void>) {
  try {
    const { name } = readDatabaseEnv(process.env);
    if (env.nodeEnv === "production" || !/^nexora_(dev|test)$/.test(name)) {
      throw new Error("Unsafe target");
    }
    try {
      await work(await getDatabase());
    } finally {
      await closeDatabase();
    }
  } catch (error) {
    const code = error instanceof Error && "code" in error && typeof error.code === "number"
      ? error.code : undefined;
    console.error("Database command failed. Check local configuration, access and schema compatibility.", code ?? "");
    process.exitCode = 1;
  }
}

if (process.argv[2] === "setup") {
  await runCommand(async ({ db, collections }) => {
    await prepareCollections(db);
    await seedCategories(collections.categories);
    await prepareCollections(db, true);
    console.log("Marketplace collections, indexes and category seed prepared.");
  });
}
