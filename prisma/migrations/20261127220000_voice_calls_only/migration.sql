ALTER TYPE "CallType" RENAME TO "CallType_old";

CREATE TYPE "CallType" AS ENUM ('VOICE');

ALTER TABLE "CallSession"
  ALTER COLUMN "type" TYPE "CallType"
  USING ('VOICE'::"CallType");

DROP TYPE "CallType_old";
