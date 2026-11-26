import { startPilot } from "../../src/pilot-service.js";
import { config } from "../../src/config.js";
import { GitHub } from "../../src/github.js";
import { Store } from "../../src/store.js";
const github = new GitHub("test/repo");
github.pollPRs = async () => [];
const store = new Store("test/repo", process.env.TEST_RUNTIME!);
try {
  await startPilot(
    "test/repo",
    config({
      FLAGSMITH_PROJECT_ID: "1",
      FLAGSMITH_ENVIRONMENT_KEY: "test-scope",
      FLAGSMITH_ROLLOUT_SEGMENT_ID: "1",
    }),
    github,
    store,
    process.env.TEST_RUNTIME!,
  );
} finally {
  store.close();
}
