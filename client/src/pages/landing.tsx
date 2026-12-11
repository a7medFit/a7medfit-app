import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { CalendarCheck, PlayCircle, TrendingUp, CheckCircle2, Circle, ArrowRight } from "lucide-react";

function Logo({ size = 32, light = false }: { size?: number; light?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-label="A7medFit logo">
        <rect width="40" height="40" rx="10" fill="hsl(24,95%,53%)" />
        <path d="M12 20h4l3-7 4 14 3-7h4" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className={`font-bold text-lg tracking-tight ${light ? "text-white" : ""}`}>A7medFit</span>
    </div>
  );
}

const SAMPLE_DAY = [
  { name: "Goblet Squat", detail: "3 sets × 10 reps", done: true },
  { name: "Push-ups", detail: "3 sets × 8 reps", done: true },
  { name: "Dumbbell Row", detail: "3 sets × 10 reps", done: false },
  { name: "Plank", detail: "3 × 30 seconds", done: false },
];

function SampleWorkout() {
  const done = SAMPLE_DAY.filter((e) => e.done).length;
  return (
    <div className="rounded-2xl bg-white text-slate-900 shadow-2xl shadow-black/30 p-5 w-full max-w-sm" aria-label="Example of a day's workout">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Today · Monday</p>
          <p className="font-semibold mt-0.5">Full Body, Week 1</p>
        </div>
        <span className="text-xs font-semibold text-orange-600 bg-orange-50 px-2 py-1 rounded-full">
          {done}/{SAMPLE_DAY.length} done
        </span>
      </div>
      <div className="mt-3 h-2 rounded-full bg-slate-100">
        <div className="h-2 rounded-full bg-orange-500" style={{ width: `${(done / SAMPLE_DAY.length) * 100}%` }} />
      </div>
      <ul className="mt-4 space-y-2">
        {SAMPLE_DAY.map((e) => (
          <li key={e.name} className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 ${e.done ? "border-green-200 bg-green-50/50" : "border-slate-200"}`}>
            {e.done ? <CheckCircle2 className="w-5 h-5 text-green-600 shrink-0" /> : <Circle className="w-5 h-5 text-slate-300 shrink-0" />}
            <div className="flex-1 min-w-0">
              <p className={`text-sm font-medium ${e.done ? "text-slate-500" : ""}`}>{e.name}</p>
              <p className="text-xs text-slate-500">{e.detail}</p>
            </div>
            <PlayCircle className="w-5 h-5 text-slate-400 shrink-0" aria-hidden="true" />
          </li>
        ))}
      </ul>
    </div>
  );
}

const FEATURES = [
  {
    icon: CalendarCheck,
    title: "Know exactly what to do",
    text: "Every training day lists your exercises, sets and reps. No guessing when you walk into the gym.",
  },
  {
    icon: PlayCircle,
    title: "Learn the right form",
    text: "Exercises come with how-to videos, so you can see the movement before you try it.",
  },
  {
    icon: TrendingUp,
    title: "See yourself improve",
    text: "Tick off each set with the reps and weight you did. Your last session is there next time, so you know what to beat.",
  },
];

const STEPS = [
  { title: "Create your account", text: "It takes less than a minute." },
  { title: "Get your plan", text: "Your coach gives you a weekly schedule that fits your goal." },
  { title: "Train and tick it off", text: "Open today's workout on your phone at the gym and log each set." },
];

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Top bar */}
      <header className="bg-[hsl(222,47%,8%)]">
        <div className="max-w-6xl mx-auto flex items-center justify-between px-5 py-4">
          <Logo light />
          <nav className="flex items-center gap-2">
            <Link href="/login">
              <Button variant="ghost" className="text-slate-200 hover:text-white hover:bg-white/10" data-testid="link-sign-in">
                Sign in
              </Button>
            </Link>
            <Link href="/register">
              <Button className="hidden sm:inline-flex" data-testid="link-get-started-nav">Get started</Button>
            </Link>
          </nav>
        </div>
      </header>

      {/* Hero */}
      <section className="bg-[hsl(222,47%,8%)] text-white relative overflow-hidden">
        <div className="absolute -top-24 -right-24 w-96 h-96 rounded-full border border-orange-400/10" aria-hidden="true" />
        <div className="absolute -top-12 -right-12 w-72 h-72 rounded-full border border-orange-400/10" aria-hidden="true" />
        <div className="max-w-6xl mx-auto px-5 pt-10 pb-16 lg:pt-16 lg:pb-24 grid lg:grid-cols-2 gap-12 items-center relative">
          <div>
            <p className="text-orange-400 font-semibold text-sm uppercase tracking-wider">For gym beginners</p>
            <h1 className="text-4xl sm:text-5xl font-bold leading-tight mt-3">
              Your gym plan,<br />day by day.
            </h1>
            <p className="text-slate-300 text-lg leading-relaxed mt-5 max-w-md">
              A7medFit gives you a clear workout for every training day: what to do, how many sets and reps, and how to do it.
              Just open today's plan and follow it.
            </p>
            <div className="flex flex-col sm:flex-row gap-3 mt-8">
              <Link href="/register">
                <Button size="lg" className="w-full sm:w-auto text-base" data-testid="link-get-started-hero">
                  Get started <ArrowRight className="w-4 h-4 ml-1" />
                </Button>
              </Link>
              <Link href="/login">
                <Button size="lg" variant="outline" className="w-full sm:w-auto text-base bg-transparent text-white border-white/25 hover:bg-white/10 hover:text-white">
                  I already have an account
                </Button>
              </Link>
            </div>
          </div>
          <div className="flex justify-center lg:justify-end">
            <SampleWorkout />
          </div>
        </div>
      </section>

      {/* Features */}
      <section className="max-w-6xl mx-auto px-5 py-16 lg:py-20">
        <h2 className="text-2xl sm:text-3xl font-bold text-center">Built for people who are just starting</h2>
        <p className="text-muted-foreground text-center mt-3 max-w-xl mx-auto">
          Walking into a gym without a plan is the hardest part. A7medFit gives you the structure, so you can focus on showing up.
        </p>
        <div className="grid md:grid-cols-3 gap-5 mt-10">
          {FEATURES.map((f) => (
            <div key={f.title} className="rounded-2xl border bg-card p-6">
              <div className="w-11 h-11 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
                <f.icon className="w-6 h-6" />
              </div>
              <h3 className="font-semibold text-lg mt-4">{f.title}</h3>
              <p className="text-muted-foreground text-sm leading-relaxed mt-2">{f.text}</p>
            </div>
          ))}
        </div>
      </section>

      {/* How it works */}
      <section className="bg-card border-y">
        <div className="max-w-6xl mx-auto px-5 py-16 lg:py-20">
          <h2 className="text-2xl sm:text-3xl font-bold text-center">How it works</h2>
          <ol className="grid md:grid-cols-3 gap-8 mt-10">
            {STEPS.map((s, i) => (
              <li key={s.title} className="flex md:flex-col gap-4">
                <span className="w-10 h-10 shrink-0 rounded-full bg-primary text-primary-foreground font-bold flex items-center justify-center">
                  {i + 1}
                </span>
                <div>
                  <h3 className="font-semibold text-lg">{s.title}</h3>
                  <p className="text-muted-foreground text-sm leading-relaxed mt-1">{s.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Final call to action */}
      <section className="max-w-6xl mx-auto px-5 py-16 lg:py-20">
        <div className="rounded-3xl bg-[hsl(222,47%,8%)] text-white px-6 py-12 text-center">
          <h2 className="text-2xl sm:text-3xl font-bold">Ready for your first workout?</h2>
          <p className="text-slate-300 mt-3">Create your account and get a plan you can follow from day one.</p>
          <Link href="/register">
            <Button size="lg" className="mt-7 text-base" data-testid="link-get-started-bottom">
              Get started <ArrowRight className="w-4 h-4 ml-1" />
            </Button>
          </Link>
        </div>
      </section>

      <footer className="border-t">
        <div className="max-w-6xl mx-auto px-5 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-muted-foreground">
          <Logo size={24} />
          <p>© {new Date().getFullYear()} A7medFit. All rights reserved.</p>
        </div>
      </footer>
    </div>
  );
}
