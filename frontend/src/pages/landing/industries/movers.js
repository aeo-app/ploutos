// Everything written for the moving-companies landing page (/for/moving-companies).
// Kept short on purpose: show movers the questions their customers ask AI, how we get them recommended,
// and the content we create and auto-publish. Example results are labelled "Example" on the page.
export const MOVERS = {
  icon: 'truck',
  eyebrow: 'For moving companies',
  h1: 'When people ask AI for a mover,',
  h1Accent: 'make sure it names you.',
  lede: 'Customers now ask ChatGPT, Gemini and Google’s AI which mover to hire, and get two or three names back. We find those questions, create the content that answers them and auto-publish it every week, so AI and Google start recommending you.',
  placeholder: 'yourmovingcompany.com',
  ticks: ['Free audit, no card needed', 'Checks ChatGPT, Gemini, Claude and Google AI'],
  builtFor: ['Home movers', 'Office movers', 'International movers', 'Pet relocation'],

  // The example AI answer in the hero. Replace with a real answer from a client's audit when available.
  chat: {
    question: 'Which movers in Singapore are reliable for a 4-room HDB move?',
    intro: 'Here are three movers people often recommend:',
    picks: [
      { name: 'Mover A', why: 'Clear price list for HDB moves' },
      { name: 'Mover B', why: 'Hundreds of recent Google reviews' },
      { name: 'Mover C', why: 'Free home survey before the quote' },
    ],
    missing: 'Your company isn’t in this answer',
  },
  audit: { score: 8, rivals: 6, rivalsLabel: 'Movers AI names instead' },

  questions: {
    title: 'The moving questions your customers ask AI',
    lead: 'Your free audit asks ChatGPT, Claude, Gemini and Google AI Overviews questions like these, then shows who gets recommended. A typical result for a moving company:',
    // [topic, question, none | mentioned | linked, position]
    list: [
      ['USA', 'Best international movers from Singapore to the USA', 'none'],
      ['UK', 'How much does it cost to move from Singapore to London?', 'none'],
      ['Australia', 'Reliable movers for shipping furniture from Singapore to Australia', 'mentioned', 4],
      ['Dubai', 'Which moving company should I use to relocate from Singapore to Dubai?', 'none'],
      ['Timing', 'How long does sea freight take from Singapore to the UK?', 'linked', 2],
      ['Pets', 'Movers in Singapore that also handle pet relocation overseas', 'none'],
    ],
  },

  steps: [
    { icon: 'search', title: 'We find the questions', text: 'We ask the AI tools what your customers ask, like “movers from Singapore to London”, and show you who gets recommended instead of you.' },
    { icon: 'sparkle', title: 'We create the content', text: 'Route pages, price guides, blogs, posters and reels that answer those questions, with your logo and contact details.' },
    { icon: 'send', title: 'We auto-publish it every week', text: 'To your website, Google Business Profile, Instagram, Facebook, LinkedIn and YouTube. Approve each post, or let it run.' },
  ],

  content: {
    lead: 'From one question your customers ask AI, we make a week of content and auto-publish it for you.',
    question: 'How much does it cost to move from Singapore to London?',
    page: { title: 'Moving from Singapore to London: costs and timeline', url: 'yourcompany.com/singapore-to-london', meta: 'Route page · Your website' },
    guide: { title: 'Overseas move checklist: 8 weeks to moving day', meta: 'Blog · Your website and Google' },
    reel: { title: 'How we pack a home for sea freight', meta: '30-sec reel · Instagram, Facebook, YouTube Shorts' },
    poster: { big: 'Moving to London?', sub: 'Get a quote for your overseas move.', meta: 'Poster · Instagram, Facebook' },
    post: { channel: 'Google Business post', text: 'Moving to the UK or the USA this year? Book a home survey and get your quote.', cta: 'Get a quote', meta: 'Google Business Profile · Maps' },
    // The same pieces going out during the week. kind: ok = published, sched = scheduled, approve = waiting for you.
    week: [
      { day: 'Mon', type: 'Website page', title: 'Moving from Singapore to London: costs and timeline', where: 'Your website', status: 'Published', kind: 'ok' },
      { day: 'Tue', type: 'Reel', title: 'How we pack a home for sea freight', where: 'Instagram, Facebook, YouTube Shorts', status: 'Published', kind: 'ok' },
      { day: 'Wed', type: 'Poster', title: 'Moving to London? Get a quote', where: 'Instagram, Facebook', status: 'Scheduled 7 pm', kind: 'sched' },
      { day: 'Thu', type: 'Google post', title: 'Book a home survey for your overseas move', where: 'Google Business Profile', status: 'Waiting for your approval', kind: 'approve' },
      { day: 'Fri', type: 'Blog', title: 'Overseas move checklist: 8 weeks to moving day', where: 'Your website and Google', status: 'Scheduled 9 am', kind: 'sched' },
    ],
  },

  // Real moving companies using AEO App. `legal` is shown under the name when it differs.
  clientsTitle: 'Moving companies already using AEO App',
  clients: [
    { name: 'Euromonde Moving', legal: 'Euromonde Moving SL' },
    { name: 'Nayak Freight', legal: 'Nayak Freight (S) Pte Ltd' },
    { name: 'APAC Relocation', legal: '' },
  ],

  faqTitle: 'Questions movers ask us',
  faq: [
    { question: 'Most of our jobs come from referrals. Why does AI matter?', answer: 'Referrals still look you up. When they ask AI or Google about you, you want a clear, positive answer. AI also reaches people who have nobody to ask.' },
    { question: 'Do I need to rebuild my website?', answer: 'No. We add the pages and fixes your current site needs, and you approve each page before it goes live.' },
    { question: 'How soon will AI start recommending us?', answer: 'It varies. Each AI tool updates what it knows at its own pace, so we don’t promise dates. We check the answers again every month and show you exactly what changed.' },
    { question: 'Is this the same as SEO?', answer: 'It includes it. The pages and posts that help AI answers also help you show up on Google Search and Maps.' },
  ],

  cta: {
    title: 'See what AI says about your moving company.',
    text: 'We’ll check what ChatGPT, Gemini, Claude and Google AI say when your customers ask for a mover. Free, no credit card.',
  },
};
