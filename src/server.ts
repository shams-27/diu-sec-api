import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";

// Fail closed on missing secrets before any request can use an empty HMAC key.
loadEnv();
createApp().listen(process.env.PORT ?? 4000);
