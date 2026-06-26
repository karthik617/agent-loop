/**
 * Prove the Eyes VLM organ runs on CPU: render a scene PNG and have moondream
 * describe it. Forces the organ on regardless of EYES_ENABLED.
 *   tsx --env-file-if-exists=.env scripts/eyes-demo.mts [partOfDay]
 */
import { renderScenePng } from "../lib/organs/postcard";
import { observe } from "../lib/organs/eyes";

process.env.EYES_ENABLED = "1";

const partOfDay = process.argv[2] ?? "evening";
const png = renderScenePng({
  city: "Madurai",
  partOfDay,
  weather: "clear sky",
  tempC: 29,
  totalKm: 312,
  mood: "content",
});

console.log(`scene: ${partOfDay}, ${png.length} bytes PNG`);
const t0 = Date.now();
const eyes = await observe(png.toString("base64"));
if (eyes) console.log(`✓ eyes (${eyes.model}, ${Date.now() - t0}ms): ${eyes.observation}`);
else console.log("· eyes unavailable (is moondream pulled?)");
