/**
 * Classora's own marketing site (/), from the Classora design (design-ref App.tsx).
 * Styles: saas.css (scoped to .saas, classes prefixed sx-).
 */
import { useEffect, useState, type ReactNode } from "react"
import { Link } from "react-router"
import { hasSession } from "./api"
import { InstallAppButton } from "./pwa"
import "./saas.css"

type IconName =
  | "arrow"
  | "calendar"
  | "chart"
  | "check"
  | "chevron"
  | "clock"
  | "globe"
  | "layers"
  | "menu"
  | "message"
  | "play"
  | "rupee"
  | "shield"
  | "spark"
  | "users"
  | "x";

function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, ReactNode> = {
    arrow: (
      <>
        <path d="M5 12h14" />
        <path d="m13 6 6 6-6 6" />
      </>
    ),
    calendar: (
      <>
        <path d="M6 2v4M18 2v4M3 9h18" />
        <rect x="3" y="4" width="18" height="18" rx="3" />
        <path d="m8 15 2 2 5-5" />
      </>
    ),
    chart: (
      <>
        <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
      </>
    ),
    check: <path d="m5 12 4 4L19 6" />,
    chevron: <path d="m9 18 6-6-6-6" />,
    clock: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </>
    ),
    globe: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" />
      </>
    ),
    layers: (
      <>
        <path d="m12 3 9 5-9 5-9-5 9-5Z" />
        <path d="m3 12 9 5 9-5M3 16l9 5 9-5" />
      </>
    ),
    menu: (
      <>
        <path d="M4 7h16M4 12h16M4 17h16" />
      </>
    ),
    message: <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v8Z" />,
    play: <path d="m9 7 8 5-8 5V7Z" />,
    rupee: (
      <>
        <path d="M6 5h12M6 9h12M8 5c6 0 6 8 0 8H6l8 7" />
      </>
    ),
    shield: (
      <>
        <path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z" />
        <path d="m9 12 2 2 4-5" />
      </>
    ),
    spark: (
      <>
        <path d="m12 3 1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5L12 3Z" />
        <path d="m19 16 .7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7L19 16Z" />
      </>
    ),
    users: (
      <>
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" />
      </>
    ),
    x: (
      <>
        <path d="m6 6 12 12M18 6 6 18" />
      </>
    ),
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

const features: { icon: IconName; title: string; text: string; accent: string }[] = [
  {
    icon: "globe",
    title: "Your own branded website",
    text: "Build your site by dragging sections into place, then use our address or your own domain. No coding needed.",
    accent: "blue",
  },
  {
    icon: "users",
    title: "Students & batches",
    text: "Keep student records organised, create batches and manage your growing community.",
    accent: "green",
  },
  {
    icon: "calendar",
    title: "Attendance in a few taps",
    text: "Mark daily attendance in a few taps. Students see their own attendance in their app.",
    accent: "orange",
  },
  {
    icon: "rupee",
    title: "Fee collection, simplified",
    text: "See paid and pending fees at a glance, then send polite WhatsApp reminders.",
    accent: "violet",
  },
  {
    icon: "chart",
    title: "Online exams & results",
    text: "Run online exams with a question bank, timers and anti-cheating rules, and see results at once.",
    accent: "rose",
  },
  {
    icon: "layers",
    title: "Notes & study materials",
    text: "Share homework and learning resources with the right batch, anytime.",
    accent: "cyan",
  },
];

const faqs = [
  [
    "Do I need technical knowledge to use Classora?",
    "Not at all. Classora is designed for teachers, not developers. Your website and workspace are set up through a simple guided process.",
  ],
  [
    "Can I use my own domain and branding?",
    "Yes. You can use a Classora subdomain to begin, then connect your own domain and customise your colours, logo and institute details.",
  ],
  [
    "Will students need to install an app?",
    "No. Students sign in on your website from any phone or laptop to see attendance, fees, exams, results, notices and study material.",
  ],
  [
    "Is my student and payment data secure?",
    "Yes. Every institute’s data is kept separate, each person sees only what their role allows, and fees go straight to your own Razorpay, Cashfree or UPI.",
  ],
];

export function ClassoraLanding() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [openFaq, setOpenFaq] = useState(0);

  const closeMenu = () => setMenuOpen(false);
  useEffect(() => {
    document.title = "Classora · Your teaching website, classes, fees and online exams"
    const id = "saas-fonts"
    if (!document.getElementById(id)) {
      const l = document.createElement("link")
      l.id = id
      l.rel = "stylesheet"
      l.href = "https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Manrope:wght@500;600;700;800&display=swap"
      document.head.appendChild(l)
    }
  }, []);
  const signedIn = hasSession();

  return (
    <div className="saas">
    <div className="sx-site-shell">
      <header className="sx-nav-wrap">
        <nav className="sx-nav sx-container" aria-label="Main navigation">
          <a className="sx-brand" href="#top" onClick={closeMenu} aria-label="Classora home">
            <span className="sx-brand-mark">
              <span>C</span>
            </span>
            <span>Classora</span>
          </a>
          <div className={`sx-nav-links ${menuOpen ? "sx-is-open" : ""}`}>
            <a href="#product" onClick={closeMenu}>
              Product
            </a>
            <a href="#features" onClick={closeMenu}>
              Features
            </a>
            <a href="#pricing" onClick={closeMenu}>
              Pricing
            </a>
            <a href="#stories" onClick={closeMenu}>
              Stories
            </a>
            <div className="sx-mobile-actions">
              <InstallAppButton className="sx-install" />
              <Link to="/platform/login">{signedIn ? "Dashboard" : "Log in"}</Link>
              <Link className="sx-button sx-button-small" to="/teacher-signup" onClick={closeMenu}>
                Start free <Icon name="arrow" size={16} />
              </Link>
            </div>
          </div>
          <div className="sx-nav-actions">
            <Link className="sx-login-link" to="/platform/login">
              {signedIn ? "Dashboard" : "Log in"}
            </Link>
            <Link className="sx-button sx-button-small" to="/teacher-signup">
              Start free <Icon name="arrow" size={16} />
            </Link>
          </div>
          <button
            className="sx-menu-button"
            onClick={() => setMenuOpen(!menuOpen)}
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
          >
            <Icon name={menuOpen ? "x" : "menu"} />
          </button>
        </nav>
      </header>

      <main id="top">
        <section className="sx-hero">
          <div className="sx-hero-orb sx-orb-one" />
          <div className="sx-hero-orb sx-orb-two" />
          <div className="sx-container sx-hero-grid">
            <div className="sx-hero-copy">
              <div className="sx-eyebrow">
                <Icon name="spark" size={14} /> Built for India’s independent teachers
              </div>
              <h1>
                Your teaching deserves a <em>smarter home.</em>
              </h1>
              <p className="sx-hero-lede">
                Build your brand, run every class and online exam, and collect fees—from one beautifully
                simple workspace.
              </p>
              <div className="sx-hero-actions">
                <Link className="sx-button sx-button-large" to="/teacher-signup">
                  Create your teacher site <Icon name="arrow" size={18} />
                </Link>
                <a className="sx-text-button" href="#product">
                  <span className="sx-play-icon">
                    <Icon name="play" size={16} />
                  </span>{" "}
                  See how it works
                </a>
              </div>
              <div className="sx-hero-proof">
                <div className="sx-avatar-stack">
                  <span>RS</span>
                  <span>SB</span>
                  <span>AV</span>
                </div>
                <p>
                  <strong>Made for real educators</strong>
                  <br />
                  Simple from your very first class
                </p>
              </div>
            </div>

            <div
              className="sx-hero-visual"
              aria-label="A teacher using Classora to run an online class"
            >
              <div className="sx-image-frame">
                <img
                  src="/images/classora-teacher.webp"
                  width={1400}
                  height={933}
                  fetchPriority="high"
                  alt="Teacher running an online class from her laptop"
                />
              </div>
              <div className="sx-floating-card sx-attendance-card">
                <span className="sx-float-icon sx-green">
                  <Icon name="calendar" size={19} />
                </span>
                <div>
                  <small>Today’s attendance</small>
                  <strong>28 of 30 present</strong>
                </div>
                <span className="sx-trend">93%</span>
              </div>
              <div className="sx-floating-card sx-payment-card">
                <span className="sx-float-icon sx-orange">
                  <Icon name="rupee" size={18} />
                </span>
                <div>
                  <small>Fee received</small>
                  <strong>₹18,500 this week</strong>
                </div>
              </div>
              <div className="sx-mini-stamp">
                <Icon name="shield" size={17} /> Secure & private
              </div>
            </div>
          </div>
        </section>

        <section className="sx-trust-strip">
          <div className="sx-container sx-trust-inner">
            <p>Everything you need to run your classes professionally</p>
            <div className="sx-trust-items">
              <span>
                <Icon name="check" size={15} /> No coding needed
              </span>
              <span>
                <Icon name="check" size={15} /> Mobile-first
              </span>
              <span>
                <Icon name="check" size={15} /> Built for Indian educators
              </span>
              <span>
                <Icon name="check" size={15} /> Set up in one working day
              </span>
            </div>
          </div>
        </section>

        <section className="sx-product-section sx-section" id="product">
          <div className="sx-container sx-product-grid">
            <div className="sx-dashboard-wrap">
              <div className="sx-dashboard">
                <aside className="sx-dash-sidebar">
                  <div className="sx-dash-logo">
                    <span>C</span>
                    <strong>CLASSORA</strong>
                  </div>
                  {["Overview", "Students", "Attendance", "Fees", "Tests", "Materials"].map(
                    (item, index) => (
                      <div className={`sx-dash-nav-item ${index === 0 ? "sx-active" : ""}`} key={item}>
                        <i />
                        <span>{item}</span>
                      </div>
                    ),
                  )}
                  <div className="sx-dash-profile">
                    <span>RS</span>
                    <div>
                      <strong>Rahul Sir</strong>
                      <small>Administrator</small>
                    </div>
                  </div>
                </aside>
                <div className="sx-dash-main">
                  <div className="sx-dash-top">
                    <div>
                      <small>Monday, 12 August</small>
                      <h3>Good morning, Rahul</h3>
                    </div>
                    <span className="sx-dash-avatar">RS</span>
                  </div>
                  <div className="sx-stat-grid">
                    <div>
                      <span className="sx-stat-symbol sx-blue">
                        <Icon name="users" size={17} />
                      </span>
                      <small>Total students</small>
                      <strong>284</strong>
                      <em>+12 this month</em>
                    </div>
                    <div>
                      <span className="sx-stat-symbol sx-green">
                        <Icon name="calendar" size={17} />
                      </span>
                      <small>Attendance</small>
                      <strong>92%</strong>
                      <em>Today</em>
                    </div>
                    <div>
                      <span className="sx-stat-symbol sx-orange">
                        <Icon name="rupee" size={17} />
                      </span>
                      <small>Fees collected</small>
                      <strong>₹84k</strong>
                      <em>78% collected</em>
                    </div>
                  </div>
                  <div className="sx-dash-lower">
                    <div className="sx-chart-card">
                      <div className="sx-card-heading">
                        <strong>Class performance</strong>
                        <small>Last 6 tests</small>
                      </div>
                      <div className="sx-bars">
                        {[45, 62, 53, 72, 67, 86, 78].map((h, i) => (
                          <span key={i} style={{ height: `${h}%` }} />
                        ))}
                      </div>
                      <div className="sx-chart-labels">
                        <span>Mar</span>
                        <span>Apr</span>
                        <span>May</span>
                        <span>Jun</span>
                        <span>Jul</span>
                      </div>
                    </div>
                    <div className="sx-activity-card">
                      <div className="sx-card-heading">
                        <strong>Recent activity</strong>
                        <small>View all</small>
                      </div>
                      {[
                        ["AK", "Ananya paid fees", "Just now"],
                        ["RV", "Test results added", "24 min"],
                        ["MS", "Material shared", "1 hour"],
                      ].map(([a, b, c]) => (
                        <div className="sx-activity" key={b}>
                          <span>{a}</span>
                          <div>
                            <strong>{b}</strong>
                            <small>{c}</small>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
              <div className="sx-dashboard-note">
                <Icon name="spark" size={16} /> One calm place for your whole teaching business
              </div>
            </div>
            <div className="sx-product-copy">
              <span className="sx-section-kicker">A better way to work</span>
              <h2>
                More time teaching.
                <br />
                <em>Less time managing.</em>
              </h2>
              <p>
                Classora brings your website, admissions, classes, exams and fees together—so nothing gets
                lost between notebooks, spreadsheets and chat messages.
              </p>
              <div className="sx-benefit-list">
                <div>
                  <span>
                    <Icon name="clock" size={19} />
                  </span>
                  <div>
                    <strong>Save hours every week</strong>
                    <p>Automate repetitive admin and find every detail in seconds.</p>
                  </div>
                </div>
                <div>
                  <span>
                    <Icon name="message" size={19} />
                  </span>
                  <div>
                    <strong>Win more admissions</strong>
                    <p>Website enquiries land in one inbox, ready for a quick call back.</p>
                  </div>
                </div>
                <div>
                  <span>
                    <Icon name="chart" size={19} />
                  </span>
                  <div>
                    <strong>Grow with confidence</strong>
                    <p>Use clear insights to make better decisions for every batch.</p>
                  </div>
                </div>
              </div>
              <a className="sx-inline-link" href="#features">
                Explore all features <Icon name="arrow" size={17} />
              </a>
            </div>
          </div>
        </section>

        <section className="sx-features-section sx-section" id="features">
          <div className="sx-container">
            <div className="sx-section-heading">
              <span className="sx-section-kicker">Everything you need</span>
              <h2>
                Simple tools. <em>Serious impact.</em>
              </h2>
              <p>
                Designed around the way Indian teachers actually run their classes—not the other way
                around.
              </p>
            </div>
            <div className="sx-feature-grid">
              {features.map((feature) => (
                <article className="sx-feature-card" key={feature.title}>
                  <span className={`sx-feature-icon sx-${feature.accent}`}>
                    <Icon name={feature.icon} size={22} />
                  </span>
                  <h3>{feature.title}</h3>
                  <p>{feature.text}</p>
                  <a href="#pricing" aria-label={`Learn more about ${feature.title}`}>
                    <Icon name="arrow" size={17} />
                  </a>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="sx-story-section sx-section" id="stories">
          <div className="sx-container sx-story-card">
            <div className="sx-story-copy">
              <span className="sx-quote-mark">“</span>
              <blockquote>
                Classora gave my coaching centre the professional identity I always wanted. Students get
                every update, and I finally know exactly which fees are pending.
              </blockquote>
              <div className="sx-story-person">
                <span>SP</span>
                <div>
                  <strong>Shreya Patel</strong>
                  <small>Founder, SP Learning Studio · Ahmedabad</small>
                </div>
              </div>
            </div>
            <div className="sx-story-results">
              <div>
                <strong>8 hrs</strong>
                <span>saved every week</span>
              </div>
              <div>
                <strong>96%</strong>
                <span>fees collected on time</span>
              </div>
              <div>
                <strong>240+</strong>
                <span>students managed</span>
              </div>
            </div>
          </div>
        </section>

        <section className="sx-pricing-section sx-section" id="pricing">
          <div className="sx-container">
            <div className="sx-section-heading">
              <span className="sx-section-kicker">Simple, transparent pricing</span>
              <h2>
                Start small. <em>Grow without limits.</em>
              </h2>
              <p>Try every essential feature free for 14 days. No credit card required.</p>
            </div>
            <div className="sx-pricing-grid">
              <article className="sx-price-card">
                <span className="sx-plan-label">STARTER</span>
                <h3>
                  <sup>₹</sup>399 <small>/ month</small>
                </h3>
                <p>For independent tutors starting their digital journey.</p>
                <ul>
                  {[
                    "Up to 75 active students",
                    "Branded teacher website",
                    "Attendance and fees",
                    "Tests and materials",
                  ].map((x) => (
                    <li key={x}>
                      <span>
                        <Icon name="check" size={14} />
                      </span>
                      {x}
                    </li>
                  ))}
                </ul>
                <Link className="sx-button sx-button-secondary" to="/teacher-signup">
                  Start 14-day trial <Icon name="arrow" size={16} />
                </Link>
              </article>
              <article className="sx-price-card sx-featured">
                <div className="sx-popular">MOST POPULAR</div>
                <span className="sx-plan-label">GROWTH</span>
                <h3>
                  <sup>₹</sup>999 <small>/ month</small>
                </h3>
                <p>For established teachers and growing coaching centres.</p>
                <ul>
                  {[
                    "Up to 300 active students",
                    "Custom domain and branding",
                    "WhatsApp fee reminders",
                    "Online exams & question bank",
                    "Priority support",
                  ].map((x) => (
                    <li key={x}>
                      <span>
                        <Icon name="check" size={14} />
                      </span>
                      {x}
                    </li>
                  ))}
                </ul>
                <Link className="sx-button" to="/teacher-signup">
                  Start 14-day trial <Icon name="arrow" size={16} />
                </Link>
              </article>
            </div>
            <p className="sx-pricing-note">
              Coaching centre with several teachers? The <strong>Institute</strong> plan is ₹2,499 / month with unlimited students and staff accounts.
            </p>
          </div>
        </section>

        <section className="sx-faq-section sx-section">
          <div className="sx-container sx-faq-grid">
            <div className="sx-faq-intro">
              <span className="sx-section-kicker">Questions, answered</span>
              <h2>Everything you need to know.</h2>
              <p>Still curious? Apply and our team will help you set up, usually within one working day.</p>
              <Link className="sx-inline-link" to="/teacher-signup">
                Apply to join <Icon name="arrow" size={17} />
              </Link>
            </div>
            <div className="sx-faq-list">
              {faqs.map(([question, answer], index) => (
                <article className={`sx-faq-item ${openFaq === index ? "sx-open" : ""}`} key={question}>
                  <button
                    onClick={() => setOpenFaq(openFaq === index ? -1 : index)}
                    aria-expanded={openFaq === index}
                  >
                    <span>{question}</span>
                    <i>
                      <Icon name="chevron" size={18} />
                    </i>
                  </button>
                  <div className="sx-faq-answer">
                    <p>{answer}</p>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="sx-cta-section">
          <div className="sx-container sx-cta-card">
            <div className="sx-cta-orb" />
            <span className="sx-eyebrow sx-light">
              <Icon name="spark" size={14} /> Your next chapter starts here
            </span>
            <h2>
              Give your teaching the
              <br />
              home it deserves.
            </h2>
            <p>
              Join ambitious educators building more professional, organised and trusted teaching
              businesses.
            </p>
            <div className="sx-cta-actions">
              <Link className="sx-button sx-button-light sx-button-large" to="/teacher-signup">
                Create your teacher site <Icon name="arrow" size={18} />
              </Link>
              <span>No credit card · 14 days free</span>
            </div>
          </div>
        </section>
      </main>

      <footer>
        <div className="sx-container sx-footer-main">
          <div className="sx-footer-brand">
            <a className="sx-brand sx-brand-light" href="#top">
              <span className="sx-brand-mark">
                <span>C</span>
              </span>
              <span>Classora</span>
            </a>
            <p>A smarter home for India’s independent teachers and growing coaching centres.</p>
          </div>
          <div className="sx-footer-links">
            <div>
              <strong>Product</strong>
              <a href="#features">Features</a>
              <a href="#pricing">Pricing</a>
              <a href="#product">How it works</a>
            </div>
            <div>
              <strong>Company</strong>
              <a href="#stories">Stories</a>
              <Link to="/teacher-signup">Apply to join</Link>
              <Link to="/platform/login">Log in</Link>
            </div>
          </div>
        </div>
        <div className="sx-container sx-footer-bottom">
          <span>© {new Date().getFullYear()} Classora. Made with care for India’s educators.</span>
          <span>India · English</span>
        </div>
      </footer>
    </div>
    </div>
  );
}

