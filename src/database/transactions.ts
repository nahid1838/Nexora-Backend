import type { ClientSession, MongoClient } from "mongodb";

// The driver may retry the callback. Keep external side effects outside it.
export async function inTransaction<T>(
  client: MongoClient,
  work: (session: ClientSession) => Promise<T>,
): Promise<T> {
  const session = client.startSession();
  try {
    return await session.withTransaction(work, {
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
      readPreference: "primary",
      timeoutMS: 15_000,
    });
  } finally {
    await session.endSession();
  }
}
