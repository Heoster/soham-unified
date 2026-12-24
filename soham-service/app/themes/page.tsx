import type { Metadata } from 'next';

import { ThemePreview } from '@/components/themes/ThemePreview';

export const metadata: Metadata = {
  title: 'Themes · SOHAM',
  description: 'Four palettes applied to a real message. Pick one; it is remembered.',
};

export default function ThemesPage() {
  return <ThemePreview />;
}
