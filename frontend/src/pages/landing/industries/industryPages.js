// Landing pages written for one industry, each at /for/<slug> and pre-rendered at build time (see scripts/prerender).
// Kept free of imports so scrollUtils, LandingPage and the build scripts can all read it.
// The order here is the order of the list on the "Who we help" page. Page words live in ./movers.js and ./sectors.js.
//
// name: shown in lists · plural: used in sentences · who: the people who ask AI · askAbout: what they ask AI
export const INDUSTRY_LIST = [
  { slug: 'moving-companies', key: 'movers', icon: 'truck', name: 'Moving companies', plural: 'moving companies', who: 'people', askAbout: 'which mover to hire' },
  { slug: 'logistics-and-freight', key: 'logistics', icon: 'package', name: 'Logistics and freight', plural: 'logistics and freight companies', who: 'businesses', askAbout: 'which freight forwarder to use' },
  { slug: 'resorts-and-hotels', key: 'resorts', icon: 'bed', name: 'Resorts and hotels', plural: 'resorts and hotels', who: 'travellers', askAbout: 'where to stay' },
  { slug: 'travel-agencies', key: 'travel', icon: 'plane', name: 'Travel agencies', plural: 'travel agencies', who: 'travellers', askAbout: 'which agency to book with' },
  { slug: 'restaurants-and-cafes', key: 'restaurants', icon: 'utensils', name: 'Restaurants and cafés', plural: 'restaurants and cafés', who: 'diners', askAbout: 'where to eat' },
  { slug: 'interior-designers', key: 'interiors', icon: 'sofa', name: 'Interior design and renovation', plural: 'interior designers', who: 'homeowners', askAbout: 'which designer to hire' },
  { slug: 'real-estate-agents', key: 'realestate', icon: 'home', name: 'Real estate agents', plural: 'real estate agents', who: 'buyers and sellers', askAbout: 'which agent to trust' },
  { slug: 'medical-clinics', key: 'clinics', icon: 'stethoscope', name: 'Medical clinics', plural: 'medical clinics', who: 'patients', askAbout: 'which clinic to visit' },
  { slug: 'dental-clinics', key: 'dental', icon: 'tooth', name: 'Dental clinics', plural: 'dental clinics', who: 'patients', askAbout: 'which dentist to see' },
  { slug: 'beauty-salons-and-spas', key: 'beauty', icon: 'scissors', name: 'Beauty salons and spas', plural: 'beauty salons and spas', who: 'clients', askAbout: 'where to book a treatment' },
  { slug: 'gyms-and-fitness-studios', key: 'fitness', icon: 'activity', name: 'Gyms and fitness studios', plural: 'gyms and fitness studios', who: 'people', askAbout: 'where to train' },
  { slug: 'law-firms', key: 'law', icon: 'scale', name: 'Law firms', plural: 'law firms', who: 'clients', askAbout: 'which lawyer to hire' },
  { slug: 'accounting-firms', key: 'accounting', icon: 'calculator', name: 'Accounting firms', plural: 'accounting firms', who: 'business owners', askAbout: 'which accountant to hire' },
  { slug: 'tuition-and-education', key: 'education', icon: 'cap', name: 'Tuition and education', plural: 'tuition and education centres', who: 'parents and students', askAbout: 'which centre to choose' },
  { slug: 'home-services', key: 'homeservices', icon: 'wrench', name: 'Home services', plural: 'home service companies', who: 'homeowners', askAbout: 'who to call' },
  { slug: 'event-and-wedding-planners', key: 'events', icon: 'calendar', name: 'Event and wedding planners', plural: 'event and wedding planners', who: 'couples and companies', askAbout: 'who should plan their event' },
  { slug: 'online-stores', key: 'ecommerce', icon: 'bag', name: 'Online stores', plural: 'online stores', who: 'shoppers', askAbout: 'where to buy' },
  { slug: 'software-and-saas', key: 'saas', icon: 'code', name: 'Software and SaaS', plural: 'software and SaaS companies', who: 'buyers', askAbout: 'which software to use' },
  { slug: 'marketing-agencies', key: 'agencies', icon: 'layers', name: 'Marketing agencies', plural: 'marketing agencies', who: 'businesses', askAbout: 'which agency to hire' },
  { slug: 'car-workshops-and-dealers', key: 'automotive', icon: 'car', name: 'Car workshops and dealers', plural: 'car workshops and dealers', who: 'drivers', askAbout: 'where to take their car' },
];

/** Address → page details (title and description for the browser tab and search results). */
export const INDUSTRY_PAGES = {};
for (const s of INDUSTRY_LIST) {
  INDUSTRY_PAGES['/for/' + s.slug] = {
    ...s,
    title: s.slug === 'moving-companies'
      ? 'Get Your Moving Company Named by ChatGPT & Google'
      : `AEO App for ${s.plural} — Get recommended by ChatGPT and Google`,
    description: `When ${s.who} ask ChatGPT, Gemini or Google’s AI ${s.askAbout}, make sure they name you. Free AI visibility audit for ${s.plural}.`,
  };
}

/** The industry page for an address, or null. */
export function industryRoute(path) {
  const p = String(path || '').replace(/\/+$/, '') || '/';
  return INDUSTRY_PAGES[p] ? p : null;
}
