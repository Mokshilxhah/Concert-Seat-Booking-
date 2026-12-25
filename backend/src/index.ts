import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { initDatabase } from "./db/client.js";
import { seedDatabase, seedShowMetadata } from "./db/seed.js";
import { startHoldExpirySweeper } from "./services/holdService.js";

async function bootstrap() {
  await initDatabase();
  await seedShowMetadata();
  startHoldExpirySweeper(5000);

  const app = createApp();
  app.listen(env.PORT, () => {
    console.log(
      `TicketPulse backend listening on port ${env.PORT} (${env.NODE_ENV})`
    );
    // Warm up seat inventory in background so /health & HTTP port bind immediately
    seedDatabase().catch((err) => {
      console.error("[Background Seed Error]", err);
    });
  });
}

bootstrap().catch((err) => {
  console.error("Failed to start TicketPulse backend:", err);
  process.exit(1);
});
