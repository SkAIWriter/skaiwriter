import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router';
import { KeyRound } from 'lucide-react';
import { HelpButton } from './About';

/** The bar on every screen: the name (home is the project list), a breadcrumb, screen controls, Help, and the key icon for Config. */
export function TopBar({ children, end }: { children?: ReactNode; end?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
      <Link to="/" className="shrink-0 font-serif text-lg tracking-tight" title="All projects">
        SkAIWriter
      </Link>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {end}
        <HelpButton />
        <NavLink
          to="/config"
          title="Config: AI keys and sound"
          aria-label="Config"
          className={({ isActive }) => `inline-flex h-7 w-7 items-center justify-center rounded-md ${isActive ? 'bg-sunken text-ink' : 'text-muted hover:bg-sunken hover:text-ink'}`}
        >
          <KeyRound size={15} />
        </NavLink>
      </div>
    </header>
  );
}
