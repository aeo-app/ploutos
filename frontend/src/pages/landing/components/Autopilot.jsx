import { CheckIcon } from './ui';

const A = '/assets/landing';

const BENEFITS = [
  'A full month of posts and reels, planned in one calendar',
  'Each post sized and captioned for Instagram, Facebook, LinkedIn, YouTube Shorts and Google Business',
  'Regular Google Business posts keep you active on Google Maps',
  'Edit any caption or image before it goes live',
];

const ROWS = [
  { img: 'blog.jpeg', title: 'Mon · Blog: family weekend guide', sub: 'Website, Google Business Profile', badge: 'Published', kind: 'ok' },
  { img: 'insta-reel-cover.jpeg', title: 'Tue · Reel: first morning', sub: 'Instagram, Facebook, YouTube Shorts', badge: 'Published', kind: 'ok' },
  { img: 'social-media.jpeg', title: 'Wed · Poster: villa offer', sub: 'Instagram, Facebook', badge: 'Scheduled 7 pm', kind: 'sched' },
  { img: 'linkedin.jpeg', title: 'Thu · LinkedIn: team offsites', sub: 'Waiting for your approval', approve: true },
  { img: 'gmb.jpeg', title: 'Fri · Google post: book-direct offer', sub: 'Google Business Profile', badge: 'Scheduled 9 am', kind: 'sched' },
];

export default function Autopilot() {
  return (
    <section className="sec" id="autopilot">
      <div className="sec-in split">
        <div className="split-copy">
          <p className="eyebrow">Auto-publishing</p>
          <h2>Your social media, planned and posted for you.</h2>
          <p className="lead">Connect your accounts once. We plan your posts for the month and publish each one on the right day, on the right channel. You stay in control: nothing goes live until you approve it.</p>
          <ul className="ticks col">
            {BENEFITS.map((b) => <li key={b}><CheckIcon />{b}</li>)}
          </ul>
        </div>

        <div className="week">
          <div className="week-bar">
            <p>Lagoon Bay Resort · this week</p>
            <span className="pill">Example data</span>
          </div>
          {ROWS.map((r) => (
            <div className="week-row" key={r.title}>
              <img src={`${A}/${r.img}`} alt="" width="56" height="56" loading="lazy" />
              <div className="week-info"><p className="t">{r.title}</p><p className="s">{r.sub}</p></div>
              {r.approve ? (
                <div className="week-actions">
                  <button type="button" className="btn btn-sm btn-outline-gray">Edit</button>
                  <button type="button" className="btn btn-sm btn-primary">Approve</button>
                </div>
              ) : (
                <span className={'badge ' + r.kind}>{r.badge}</span>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
