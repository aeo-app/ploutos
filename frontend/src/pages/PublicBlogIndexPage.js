import React, { useState, useEffect } from 'react';
import { loadBlogPosts, formatBlogDate, estimateReadTime } from '../utils/blogPosts';
import { openAuthScreen } from '../context/AuthContext';
import Nav from './landing/components/Nav.jsx';
import Footer from './landing/components/Footer.jsx';
import './landing/LandingPage.css';
import s from './PublicBlogIndexPage.module.css';

/**
 * Reached at /blog — same standalone-outside-the-authenticated-app
 * pattern as PublicBlogPostPage.js and ConnectPageApprovalPage.js (see
 * App.js's top-level path check). This is the actual "blog index" a
 * crawler or human visitor lands on to see every post — the landing
 * page's own Blog section only ever teases the 3 most recent.
 */
export function PublicBlogIndexPage({ initialPosts }) {
  const [posts, setPosts] = useState(initialPosts || undefined);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (initialPosts) return; // prerender already resolved this — skip the fetch entirely
    loadBlogPosts().then(setPosts).catch(e => setError(e.message || 'Could not load posts.'));
    // eslint-disable-next-line
  }, []);

  // Same defense-in-depth reasoning as PublicBlogPostPage.js — a normal
  // deployed page load already has these baked in by the prerender step.
  useEffect(() => {
    document.title = 'Blog - Blog Posts on AI Search Insights & Trends';
    let tag = document.querySelector('meta[name="description"]');
    if (!tag) {
      tag = document.createElement('meta');
      tag.setAttribute('name', 'description');
      document.head.appendChild(tag);
    }
    tag.setAttribute('content', 'Articles and updates from the AEO-APP.ai team on AI search visibility, answer-engine optimization, and content strategy.');
  }, []);

  return (
    <div className={s.wrap}>
      {/* The same navbar and footer as the home page. Their styles are scoped to "landingPage", so only these two parts use them. */}
      <div className={`landingPage ${s.navWrap}`}>
        <Nav active="/blog" onSignIn={() => openAuthScreen('login')} onGetStarted={() => openAuthScreen('signup')} />
      </div>

      <div className={s.content}>
        <h1 className={s.pageTitle}>Blog Posts on AI Search Insights &amp; Trends</h1>
        <p className={s.pageSub}>Articles and updates from the AEO-APP.ai team.</p>

        {error && <div className={s.error}>{error}</div>}
        {posts === undefined && !error && (
          <div className={s.grid} role="status" aria-label="Loading articles">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className={`${s.card} ${s.skeletonCard}`} aria-hidden="true">
                <div className={`${s.cardImage} ${s.skeleton}`} />
                <div className={s.cardBody}>
                  <div className={`${s.skeleton} ${s.skMeta}`} />
                  <div className={`${s.skeleton} ${s.skTitle}`} />
                  <div className={`${s.skeleton} ${s.skLine}`} />
                  <div className={`${s.skeleton} ${s.skLine} ${s.short}`} />
                </div>
              </div>
            ))}
          </div>
        )}
        {posts && posts.length === 0 && <div className={s.loading}>No posts yet.</div>}

        <div className={s.grid}>
          {(posts || []).map(post => (
            <a key={post.slug} className={s.card} href={`/blog/${post.slug}`}>
              {post.featured_image && <img className={s.cardImage} src={post.featured_image} alt="" />}
              <div className={s.cardBody}>
                <div className={s.cardMeta}>
                  {post.category && <span className={s.categoryBadge}>{post.category}</span>}
                  <span>{formatBlogDate(post.date)}</span>
                  <span>·</span>
                  <span>{estimateReadTime(post.body)}</span>
                </div>
                <h2 className={s.cardTitle}>{post.title}</h2>
                {post.excerpt && <p className={s.cardExcerpt}>{post.excerpt}</p>}
                {post.author && <div className={s.cardAuthor}>By {post.author}</div>}
              </div>
            </a>
          ))}
        </div>
      </div>

      <div className="landingPage">
        <Footer />
      </div>
    </div>
  );
}
