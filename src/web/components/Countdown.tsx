import { useEffect, useState } from 'preact/hooks';

function remainingText(iso: string): string {
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return '';
  const diff = target - Date.now();
  if (diff <= 0) return 'resetting now';
  const hours = Math.floor(diff / 3600_000);
  const minutes = Math.floor((diff % 3600_000) / 60_000);
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    return `resets in ${days}d ${hours % 24}h`;
  }
  return hours > 0 ? `resets in ${hours}h ${minutes}m` : `resets in ${minutes}m`;
}

export function Countdown({ resetsAt }: { resetsAt: string }) {
  const [text, setText] = useState(() => remainingText(resetsAt));

  useEffect(() => {
    setText(remainingText(resetsAt));
    const timer = setInterval(() => setText(remainingText(resetsAt)), 30_000);
    return () => clearInterval(timer);
  }, [resetsAt]);

  if (!text) return null;
  return <span>{text}</span>;
}
