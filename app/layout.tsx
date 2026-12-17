import '@fontsource-variable/plus-jakarta-sans';
import './globals.css';
import { APP_NAME } from '@/lib/brand';

export const metadata = { title: APP_NAME, description: 'Email-first practice management' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
