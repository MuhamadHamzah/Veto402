import { Nav } from './Nav';

export function Sidebar() {
  return (
    <nav
      aria-label="Documentation"
      className="sticky top-[var(--header)] hidden h-[calc(100vh-var(--header))] overflow-y-auto overscroll-contain pb-10 pr-2 pt-16 lg:block"
    >
      <Nav />
    </nav>
  );
}
