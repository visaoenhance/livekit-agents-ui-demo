import Link from 'next/link';
import { ThemeToggle } from '@/components/theme-toggle';

export default function HomePage() {
  return (
    <main className="relative min-h-screen bg-background text-foreground flex flex-col items-center justify-center gap-10 px-4">
      <ThemeToggle className="absolute top-4 right-4" />

      <div className="text-center space-y-3">
        <p className="text-xs tracking-widest uppercase text-muted-foreground font-mono">LiveKit Agents UI</p>
        <h1 className="text-4xl font-bold tracking-tight">Voice Agent Demos</h1>
        <p className="text-muted-foreground text-sm max-w-sm mx-auto">
          Reference implementations built with the official{' '}
          <a href="https://livekit.io/ui" target="_blank" rel="noopener" className="text-primary underline-offset-2 hover:underline">LiveKit Agents UI</a>{' '}
          component library.
        </p>
      </div>

      <Link
        href="/roof-quote"
        className="group w-full max-w-xs px-8 py-6 bg-card hover:bg-muted border border-border rounded-2xl text-center transition"
      >
        <div className="text-4xl mb-3">🏠</div>
        <div className="font-semibold text-lg">Roof Quote Concierge</div>
        <div className="text-xs text-muted-foreground mt-1.5">Book a roof inspection via voice</div>
        <div className="text-xs text-primary mt-4 group-hover:translate-x-0.5 transition-transform">Start demo →</div>
      </Link>
    </main>
  );
}
