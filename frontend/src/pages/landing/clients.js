// Real AEO App customers shown on the site (from our own customer list).
// Logos are copied from each company's own website into public/assets/clients.
// DJM Interiors' logo is styled text on their site, redrawn here in their font and colours.
// ZIY International has no website or logo online yet, so its name is shown instead (logo: null).
export const CLIENTS = [
  { name: 'APAC Relocation', industry: 'Moving and relocation', country: 'Singapore', logo: '/assets/clients/apac-relocation.png' },
  { name: 'Comply.LM', industry: 'Compliance software', country: 'Australia', logo: '/assets/clients/comply-lm.png' },
  { name: 'Nayak Freight', industry: 'Freight and moving', country: 'Singapore', logo: '/assets/clients/nayak-freight.jpg' },
  { name: 'Pepper and Clove', industry: 'Resort', country: 'India', logo: '/assets/clients/pepper-and-clove.png' },
  { name: 'RHAD', industry: 'Digital marketing agency', country: 'Singapore', logo: '/assets/clients/rhad.png' },
  { name: 'Euromonde Moving', industry: 'International moving', country: 'Spain', logo: '/assets/clients/euromonde-moving.png' },
  { name: 'DJM Interiors', industry: 'Interior design', country: 'India', logo: '/assets/clients/djm-interiors.png' },
  { name: 'ZIY International', industry: '', country: 'Singapore', logo: null },
];

export const clientByName = (name) => CLIENTS.find((c) => c.name === name) || null;
