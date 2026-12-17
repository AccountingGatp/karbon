// Kaarbon's own mark: a stacked inbox tray on a rounded square.
export default function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" style={{ flex: 'none' }}>
      <rect width="32" height="32" rx="8" fill="#2563eb" />
      <rect x="8" y="8" width="16" height="3" rx="1.5" fill="#fff" opacity=".55" />
      <rect x="8" y="13" width="16" height="3" rx="1.5" fill="#fff" opacity=".8" />
      <path d="M7 18h5l1.5 2.5h5L20 18h5v5a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2z" fill="#fff" />
    </svg>
  );
}
