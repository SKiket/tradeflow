"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createClient } from "@/lib/supabase/client";

export function LoginForm() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError(null);

    const supabase = createClient();
    const redirectTo = `${window.location.origin}/auth/callback`;

    const { error: signInError } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: {
        emailRedirectTo: redirectTo,
        shouldCreateUser: true,
      },
    });

    setLoading(false);

    if (signInError) {
      setError(signInError.message);
      return;
    }

    setSent(true);
  }

  if (sent) {
    return (
      <div className="space-y-3 text-center">
        <h2 className="font-[family-name:var(--font-heading)] text-lg font-semibold text-[var(--copalla-navy)]">
          Check your email
        </h2>
        <p className="text-sm text-[var(--tf-text-secondary)]">
          We sent a magic link to <strong>{email}</strong>. Click the link to
          sign in — no password needed.
        </p>
        <Button
          variant="ghost"
          type="button"
          className="text-[var(--copalla-navy)] hover:bg-[color-mix(in_srgb,var(--copalla-mint)_18%,transparent)] hover:text-[var(--copalla-navy)] focus-visible:ring-[var(--copalla-mint)]/50"
          onClick={() => {
            setSent(false);
            setEmail("");
          }}
        >
          Use a different email
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="email" className="text-[var(--tf-text-primary)]">
          Email address
        </Label>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
          className="border-[var(--tf-border)] bg-[var(--tf-bg-surface)] text-[var(--tf-text-primary)] focus-visible:border-[var(--copalla-navy)] focus-visible:ring-[var(--copalla-mint)]/45"
        />
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Button
        type="submit"
        disabled={loading}
        className="h-11 w-full bg-[var(--copalla-navy)] text-[var(--copalla-white)] hover:bg-[var(--copalla-navy-mid)] focus-visible:border-[var(--copalla-navy)] focus-visible:ring-[var(--copalla-mint)]/55"
      >
        {loading ? "Sending…" : "Send magic link"}
      </Button>
    </form>
  );
}
