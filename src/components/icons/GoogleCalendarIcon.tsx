// Ícone do Google Agenda (quadrado branco, cantos nas 4 cores do Google e "31").
export const GoogleCalendarIcon = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 48 48" className={className} aria-hidden xmlns="http://www.w3.org/2000/svg">
    <rect x="8" y="8" width="32" height="32" rx="4" fill="#fff" stroke="#dadce0" strokeWidth="1" />
    <path d="M8 12a4 4 0 0 1 4-4h4v8H8z" fill="#1a73e8" />
    <path d="M40 12a4 4 0 0 0-4-4h-4v8h8z" fill="#ea4335" />
    <path d="M8 36a4 4 0 0 0 4 4h4v-8H8z" fill="#34a853" />
    <path d="M40 36a4 4 0 0 1-4 4h-4v-8h8z" fill="#fbbc04" />
    <text x="24" y="30" textAnchor="middle" fontSize="13" fontWeight="700" fill="#1a73e8" fontFamily="Arial, Helvetica, sans-serif">31</text>
  </svg>
);
