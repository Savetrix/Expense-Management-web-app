// Writes the chat's tools into the MCP connector (src/lib/chatbot/agentTools.ts).
// Run: npm run mcp:tools
import { writeFileSync } from "node:fs";

import { renderSharedToolsFile } from "../src/lib/chatbot/agentTools";

writeFileSync(new URL("../mcp/mcp-server/src/tools/shared.generated.ts", import.meta.url), renderSharedToolsFile());
console.log("mcp/mcp-server/src/tools/shared.generated.ts written");
