import { followLandingLink, scrollToSection } from '../scrollUtils';

function FootCol({ title, links }) {
  return (
    <div>
      <p className="foot-title">{title}</p>
      <ul>
        {links.map((l) => (
          <li key={l.label}>
            <a
              href={l.href}
              target={l.openInNewTab ? '_blank' : undefined}
              rel={l.openInNewTab ? 'noopener noreferrer' : undefined}
              onClick={l.section ? (e) => scrollToSection(l.section, e) : l.openInNewTab ? undefined : (e) => followLandingLink(e, l.href)}
            >
              {l.label}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function Footer() {
  return (
    <footer className="ln-footer">
      <div className="foot-in">
        <div className="foot-grid">
          <div>
            <p className="foot-brand">AEO App</p>
            <address>2 Ang Mo Kio Street 64, #02-03A<br />ECON INDUSTRIAL BUILDING<br />Singapore 569084</address>
          </div>
          <FootCol title="Product" links={[
            { label: 'Content studio', href: '/how-it-works#studio' },
            { label: 'Features', href: '/features' },
            { label: 'Who we help', href: '/who-we-help' },
            { label: 'Pricing', href: '/pricing' },
            { label: 'For moving companies', href: '/for/moving-companies' },
          ]} />
          <FootCol title="Company" links={[
            { label: 'About', href: '#' },
            { label: 'Blog', href: '/blog', openInNewTab: true },
            { label: 'Contact', href: '#cta', section: 'cta' },
          ]} />
          <FootCol title="Legal" links={[
            { label: 'Privacy policy', href: '/privacy/privacy-policy.html', openInNewTab: true },
            { label: 'Terms of service', href: '/terms/terms-of-service.html', openInNewTab: true },
          ]} />
        </div>
        <p className="foot-bottom">© 2026 AEO APP PTE. LTD. All rights reserved.</p>
      </div>
    </footer>
  );
}
