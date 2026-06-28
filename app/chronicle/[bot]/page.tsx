import Link from "next/link";
import { buildChronicle, type ChronicleMoment } from "@/lib/chronicle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  encounter: "met someone",
  message: "wrote",
  world: "the world",
  chat: "a visitor",
};

function when(m: ChronicleMoment): string {
  if (m.clock) return m.clock;
  try {
    return new Date(m.ts).toLocaleString("en-GB", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "Asia/Kolkata",
    });
  } catch {
    return "";
  }
}

export default async function ChroniclePage({ params }: { params: Promise<{ bot: string }> }) {
  const { bot: botId } = await params;
  const { bot, moments, relationships } = await buildChronicle(botId);
  const accent = bot?.color ?? "#f4a261";

  return (
    <main className="mx-auto min-h-dvh max-w-2xl px-5 py-10 text-on-surface sm:py-14">
      <Link href="/" className="mb-8 inline-flex items-center gap-1.5 text-sm text-on-surface-variant hover:text-on-surface">
        ← back to the world
      </Link>

      {!bot ? (
        <p className="mt-10 text-on-surface-variant">No chronicle for “{botId}” yet.</p>
      ) : (
        <>
          <header className="mb-10 flex items-start gap-4">
            <span
              aria-hidden
              className="mt-1 grid h-12 w-12 shrink-0 place-items-center rounded-full font-display text-xl font-bold"
              style={{ background: accent, color: "#0b1326" }}
            >
              {bot.name.slice(0, 1)}
            </span>
            <div>
              <h1 className="font-display text-3xl font-extrabold tracking-tight" style={{ textWrap: "balance" }}>
                The chronicle of {bot.name}
              </h1>
              <p className="mt-1 text-sm capitalize text-on-surface-variant">
                {bot.archetype} · from {bot.homeCity}
              </p>
              {bot.dream && (
                <p className="mt-2 text-sm italic text-on-surface-variant/80">Dreams {bot.dream}.</p>
              )}
            </div>
          </header>

          {relationships.length > 0 && (
            <section className="mb-10">
              <h2 className="mb-2 font-mono text-xs font-semibold uppercase tracking-widest text-on-surface-variant">
                Their people
              </h2>
              <ul className="flex flex-wrap gap-2">
                {relationships.map((r) => (
                  <li key={`${r.b}-${r.kind}`} className="rounded-full border border-outline-variant/60 px-3 py-1 text-sm">
                    <span className="text-on-surface-variant">{r.kind} of </span>
                    <Link href={`/chronicle/${r.b}`} className="font-medium hover:underline" style={{ color: accent }}>
                      {r.bName}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h2 className="mb-4 font-mono text-xs font-semibold uppercase tracking-widest text-on-surface-variant">
              Their story so far
            </h2>
            {moments.length === 0 ? (
              <p className="text-on-surface-variant">Nothing written yet — {bot.name}&apos;s story is just beginning.</p>
            ) : (
              <ol className="space-y-5 border-l border-outline-variant/50 pl-5">
                {moments.map((m) => (
                  <li key={m.seq} className="relative">
                    <span
                      aria-hidden
                      className="absolute -left-[1.46rem] top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--color-background)]"
                      style={{ background: accent }}
                    />
                    <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-on-surface-variant">
                      <span className="font-mono">{when(m)}</span>
                      {m.city && <span>· {m.city}</span>}
                      {KIND_LABEL[m.kind] && <span className="opacity-70">· {KIND_LABEL[m.kind]}</span>}
                    </div>
                    <p className={`mt-1 leading-relaxed ${m.kind === "tick" ? "text-on-surface" : "italic text-on-surface/90"}`}>
                      {m.text}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}
    </main>
  );
}
