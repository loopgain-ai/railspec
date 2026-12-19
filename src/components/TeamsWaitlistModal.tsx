import {
  type FormEvent,
  type MouseEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

const CLIENT_EMAIL_PATTERN =
  /^[^\s@<>(),;:\\"[\]]+@[^\s@<>(),;:\\"[\]]+\.[^\s@<>(),;:\\"[\]]{2,}$/;

const TEAM_SIZE_OPTIONS = ["2–5", "6–20", "21–50", "50+"] as const;
type TeamSizeOption = (typeof TEAM_SIZE_OPTIONS)[number];

const SENDER_MAILING_ADDRESS =
  "551 Lakeshore Rd E, Suite 285, Mississauga, ON L5G 0A8, Canada";
const SENDER_CONTACT_EMAIL = "hello@railspec.dev";

interface TeamsWaitlistModalProps {
  open: boolean;
  onClose: () => void;
}

export function TeamsWaitlistModal({ open, onClose }: TeamsWaitlistModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  const emailId = useId();
  const companyId = useId();
  const roleId = useId();
  const teamSizeLabelId = useId();
  const includeUpdatesId = useId();
  const honeypotId = useId();

  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [teamSize, setTeamSize] = useState<TeamSizeOption | "">("");
  const [includeUpdates, setIncludeUpdates] = useState(false);
  const [website, setWebsite] = useState("");
  const [status, setStatus] = useState<
    "idle" | "submitting" | "success" | "error"
  >("idle");
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
      requestAnimationFrame(() => {
        emailInputRef.current?.focus();
      });
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  function resetAndClose() {
    if (status === "success") {
      setEmail("");
      setCompany("");
      setRole("");
      setTeamSize("");
      setIncludeUpdates(false);
      setWebsite("");
      setStatus("idle");
      setFeedback("");
    }
    onClose();
  }

  function handleDialogClick(event: MouseEvent<HTMLDialogElement>) {
    // Light-dismiss when clicking directly on the backdrop outside the modal card.
    if (event.target === dialogRef.current) {
      resetAndClose();
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !CLIENT_EMAIL_PATTERN.test(trimmedEmail)) {
      setStatus("error");
      setFeedback("Please enter a valid work email address.");
      emailInputRef.current?.focus();
      return;
    }

    setStatus("submitting");
    setFeedback("");

    try {
      const response = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          list: "teams",
          email: trimmedEmail,
          company: company.trim() || undefined,
          role: role.trim() || undefined,
          teamSize: teamSize || undefined,
          includeUpdates,
          website,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };

      if (!response.ok) {
        setStatus("error");
        setFeedback(
          data.error ||
            "Could not complete signup right now. Please try again later."
        );
        return;
      }

      setStatus("success");
      setFeedback(
        data.message ||
          "You're on the RailSpec Teams Early Access list. Check your inbox for a confirmation email."
      );
    } catch {
      setStatus("error");
      setFeedback("Network error. Please check your connection and try again.");
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onClose={resetAndClose}
      onClick={handleDialogClick}
      {...({ closedby: "any" } as Record<string, string>)}
      className="rs-modal-dialog m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-indigo-500/35 bg-zinc-950 p-0 text-zinc-100 shadow-2xl shadow-black/70 backdrop:bg-black/75 backdrop:backdrop-blur-sm overscroll-contain"
    >
      {/* Top gradient accent bar matching RailSpec emails & Studio */}
      <div
        aria-hidden="true"
        className="h-[3px] w-full bg-gradient-to-r from-indigo-500 via-violet-400 to-emerald-400"
      />

      <div className="p-6 sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <span className="inline-flex items-center rounded-full border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-medium text-indigo-300">
              Early Access
            </span>
            <h3
              id={titleId}
              className="mt-2.5 text-xl font-semibold tracking-tight text-white"
            >
              Join RailSpec Teams
            </h3>
            <p
              id={descriptionId}
              className="mt-1 text-sm text-zinc-400 leading-relaxed"
            >
              We&apos;re onboarding engineering teams in batches. Share a few
              details so we can prioritize your invite.
            </p>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:border-zinc-700 hover:text-white transition cursor-pointer"
          >
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>

        {status === "success" ? (
          <div className="mt-6 space-y-5">
            <div
              role="status"
              className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-200 leading-relaxed"
            >
              <div className="flex items-start gap-3">
                <svg
                  className="h-5 w-5 shrink-0 text-emerald-400 mt-0.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M20 6 9 17l-5-5" />
                </svg>
                <span>{feedback}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={resetAndClose}
              className="w-full min-h-11 rounded-xl bg-indigo-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-400 transition cursor-pointer"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="mt-5 space-y-4">
            <div>
              <label
                htmlFor={emailId}
                className="block text-xs font-medium text-zinc-300"
              >
                Work email <span className="text-indigo-400">*</span>
              </label>
              <input
                ref={emailInputRef}
                id={emailId}
                type="email"
                name="email"
                autoComplete="email"
                inputMode="email"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (status === "error") {
                    setStatus("idle");
                    setFeedback("");
                  }
                }}
                disabled={status === "submitting"}
                placeholder="you@company.com"
                aria-invalid={status === "error"}
                className="mt-1.5 w-full min-h-11 rounded-xl border border-zinc-700/90 bg-zinc-900/90 px-3.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
              />
            </div>

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div>
                <label
                  htmlFor={companyId}
                  className="block text-xs font-medium text-zinc-300"
                >
                  Company{" "}
                  <span className="font-normal text-zinc-500">(optional)</span>
                </label>
                <input
                  id={companyId}
                  type="text"
                  name="company"
                  autoComplete="organization"
                  maxLength={120}
                  value={company}
                  onChange={(e) => setCompany(e.target.value)}
                  disabled={status === "submitting"}
                  placeholder="Acme Corp"
                  className="mt-1.5 w-full min-h-10 rounded-xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor={roleId}
                  className="block text-xs font-medium text-zinc-300"
                >
                  Role{" "}
                  <span className="font-normal text-zinc-500">(optional)</span>
                </label>
                <input
                  id={roleId}
                  type="text"
                  name="role"
                  autoComplete="organization-title"
                  maxLength={100}
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  disabled={status === "submitting"}
                  placeholder="Eng Lead, Staff, CTO…"
                  className="mt-1.5 w-full min-h-10 rounded-xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60"
                />
              </div>
            </div>

            <div>
              <span
                id={teamSizeLabelId}
                className="block text-xs font-medium text-zinc-300"
              >
                Team size{" "}
                <span className="font-normal text-zinc-500">(optional)</span>
              </span>
              <div
                role="radiogroup"
                aria-labelledby={teamSizeLabelId}
                className="mt-1.5 grid grid-cols-4 gap-2"
              >
                {TEAM_SIZE_OPTIONS.map((option) => {
                  const selected = teamSize === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={status === "submitting"}
                      onClick={() =>
                        setTeamSize((prev) => (prev === option ? "" : option))
                      }
                      className={`min-h-9 rounded-lg border px-2 py-1.5 text-xs font-medium transition cursor-pointer disabled:opacity-60 ${
                        selected
                          ? "border-indigo-400 bg-indigo-500/20 text-indigo-200 ring-1 ring-indigo-400/40"
                          : "border-zinc-800 bg-zinc-900/80 text-zinc-300 hover:border-zinc-700 hover:text-white"
                      }`}
                    >
                      {option}
                    </button>
                  );
                })}
              </div>
            </div>

            <label
              htmlFor={includeUpdatesId}
              className="flex items-start gap-2.5 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-3 py-2.5 text-xs text-zinc-300 cursor-pointer hover:border-zinc-700/90 transition"
            >
              <input
                id={includeUpdatesId}
                type="checkbox"
                checked={includeUpdates}
                onChange={(e) => setIncludeUpdates(e.target.checked)}
                disabled={status === "submitting"}
                className="mt-0.5 h-4 w-4 rounded border-zinc-700 bg-zinc-950 text-indigo-500 accent-indigo-500 focus:ring-2 focus:ring-indigo-500/30 cursor-pointer"
              />
              <span className="leading-relaxed">
                Also send me general RailSpec release notes &amp; CLI updates
              </span>
            </label>

            {/* Honeypot field for bot mitigation */}
            <label htmlFor={honeypotId} className="sr-only">
              Website
            </label>
            <input
              id={honeypotId}
              type="text"
              name="website"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              className="sr-only"
            />

            {status === "error" && (
              <p role="alert" className="text-xs font-medium text-rose-400">
                {feedback}
              </p>
            )}

            <button
              type="submit"
              disabled={status === "submitting"}
              className="w-full min-h-11 rounded-xl bg-indigo-500 px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-indigo-950/60 hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-60 transition cursor-pointer"
            >
              {status === "submitting"
                ? "Submitting…"
                : "Request Teams Early Access"}
            </button>

            <p className="text-[11px] leading-relaxed text-zinc-500">
              By submitting, you agree to receive RailSpec Teams early access
              emails from LoopGain Technologies Inc., {SENDER_MAILING_ADDRESS},{" "}
              <a
                href={`mailto:${SENDER_CONTACT_EMAIL}`}
                className="underline hover:text-zinc-300"
              >
                {SENDER_CONTACT_EMAIL}
              </a>
              . Unsubscribe anytime.
            </p>
          </form>
        )}
      </div>
    </dialog>
  );
}
