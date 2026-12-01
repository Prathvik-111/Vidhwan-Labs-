import { Link, NavLink, useParams } from "react-router-dom";
import { ArrowRight, ArrowUpRight, Check, Compass, Target } from "lucide-react";
import { About, Coaching, CorporatePage, HRConsulting, Labs, Learning, SectionHeading } from "./site.jsx";
import { Seo } from "./Seo.jsx";
import {
  company, hrApproach, hrAudiences, innovationPhilosophy, insightArticles, isIndexable, labsProducts, learningMethod, missionPoints, SEO, SITE_URL, STATUS_LABEL,
} from "./content.js";
import { companyValues } from "../mock-data/index.js";
import { trackCorporateEvent } from "./analytics.js";

function Steps({ items }) {
  return (
    <ol className="content-steps">
      {items.map((item, index) => <li key={item}><span>{String(index + 1).padStart(2, "0")}</span><strong>{item}</strong>{index < items.length - 1 && <ArrowRight size={15} aria-hidden="true" />}</li>)}
    </ol>
  );
}

// ---------------------------------------------------------------- About
export function AboutRoute() {
  return (
    <>
      <Seo {...SEO["/about"]} path="/about" />
      <CorporatePage kicker="VIDHWAN TECHNO SOLUTION" title="More than a company. A vision to create impact.">
        <About />
        <section className="content-section">
          <div className="content-shell">
            <SectionHeading kicker="WHO WE ARE" title="Technology, people and possibilities — together." />
            <div className="content-columns">
              <p>Vidhwan Techno Solution is an innovation-driven company established in 2022 by women entrepreneurs with a vision to bring technology, people and possibilities together. We operate across technology innovation, education and organisational development.</p>
              <p>Through Vidhwan Labs, we are building an AI-focused innovation ecosystem. Through our learning and development division, we empower students with technical expertise and the ability to think beyond conventional approaches. Alongside this, our HR consulting practice helps organisations improve their people processes and operational effectiveness.</p>
            </div>
            <div className="content-cards two">
              <article className="content-card"><Target size={20} aria-hidden="true" /><h3>Vision</h3><p>To create a future where technology empowers people, innovation solves meaningful problems and learning opens doors to limitless possibilities.</p></article>
              <article className="content-card"><Compass size={20} aria-hidden="true" /><h3>Mission</h3><ul>{missionPoints.map((point) => <li key={point}>{point}</li>)}</ul></article>
            </div>
            <h2 className="content-subhead">Our values</h2>
            <dl className="content-values">{companyValues.map(([name, meaning]) => <div key={name}><dt>{name}</dt><dd>{meaning}</dd></div>)}</dl>
            {company.founders.length > 0 && (
              <div className="content-founders">
                <h2 className="content-subhead">Founders</h2>
                {company.founders.map((founder) => <figure key={founder.name}><img src={founder.photo} alt={founder.photoAlt} loading="lazy" width="320" height="320" /><figcaption>{founder.name} · {founder.role}</figcaption></figure>)}
                {company.founderMessage && <blockquote>{company.founderMessage}</blockquote>}
              </div>
            )}
          </div>
        </section>
      </CorporatePage>
    </>
  );
}

// ---------------------------------------------------------------- Vidhwan Labs brand space
const LABS_NAV = [["/labs", "Labs home", true], ["/labs/about", "About Labs"], ["/labs/products", "AI products"], ["/learning", "Learning & Development"], ["/labs/projects", "Projects / Innovation"], ["/labs/institutions", "For institutions"]];

function LabsFrame({ path, title, kicker = "VIDHWAN LABS", children }) {
  return (
    <div className="labs-brand">
      <Seo {...(SEO[path] ?? SEO["/labs"])} path={path} />
      <CorporatePage kicker={kicker} title={title}>
        <div className="labs-brand-bar">
          <div className="labs-brand-mark"><span>VL<i>.</i></span><div><strong>Vidhwan Labs</strong><small>Think. Experiment. Innovate.</small></div></div>
          <nav aria-label="Vidhwan Labs">{LABS_NAV.map(([to, label, end]) => <NavLink key={to} to={to} end={end} className={({ isActive }) => (isActive ? "active" : "")}>{label}</NavLink>)}</nav>
          <p className="labs-attribution">An innovation brand of <Link to="/">Vidhwan Techno Solution</Link></p>
        </div>
        {children}
      </CorporatePage>
    </div>
  );
}

function StatusBadge({ status }) {
  return <span className={`product-status product-status-${status}`}>{STATUS_LABEL[status]}</span>;
}

export function LabsRoute() {
  return (
    <LabsFrame path="/labs" title="Technology with human intention.">
      <Labs />
      <section className="content-section"><div className="content-shell">
        <SectionHeading kicker="INNOVATION PHILOSOPHY" title="Technology should create possibilities, not complexity." />
        <Steps items={innovationPhilosophy} />
      </div></section>
      <Coaching />
      <ProductGrid />
    </LabsFrame>
  );
}

export function LabsAboutRoute() {
  return (
    <LabsFrame path="/labs/about" title="Think. Experiment. Innovate.">
      <section className="content-section"><div className="content-shell">
        <SectionHeading kicker="ABOUT LABS" title="Making AI practical, accessible and meaningful." />
        <div className="content-columns">
          <p>Vidhwan Labs is the technology innovation brand of Vidhwan Techno Solution, focused on building intelligent applications and AI-driven digital experiences. We believe artificial intelligence has the potential to transform how people learn, develop skills and solve problems.</p>
          <p>Our focus is AI-powered student applications, intelligent learning and assessment, career and placement preparation, personalised learning experiences and emerging AI technologies.</p>
        </div>
        <Steps items={innovationPhilosophy} />
      </div></section>
    </LabsFrame>
  );
}

function ProductGrid() {
  return (
    <section className="content-section"><div className="content-shell">
      <SectionHeading kicker="AI PRODUCTS" title="What we’re building." copy="Status is shown honestly: we only call a product available when people can actually use it." />
      <div className="content-cards">
        {labsProducts.map((product) => (
          <article className="content-card product-card" key={product.slug}>
            <StatusBadge status={product.status} />
            <h3>{product.name}</h3>
            <p>{product.valueProposition}</p>
            <Link className="text-link" to={`/labs/products/${product.slug}`}>See the product <ArrowRight size={15} aria-hidden="true" /></Link>
          </article>
        ))}
      </div>
    </div></section>
  );
}

export function LabsProductsRoute() {
  return <LabsFrame path="/labs/products" title="AI products for students."><ProductGrid /></LabsFrame>;
}

export function LabsProductRoute() {
  const { slug } = useParams();
  const product = labsProducts.find((item) => item.slug === slug);
  if (!product) return <CorporateNotFound />;
  return (
    <div className="labs-brand">
      <Seo title={`${product.name} — Vidhwan Labs`} description={product.valueProposition} path={`/labs/products/${product.slug}`} />
      <CorporatePage kicker="VIDHWAN LABS · PRODUCT" title={product.name}>
        <section className="content-section"><div className="content-shell product-detail">
          <div className="product-head">
            <div className="product-logo" aria-hidden="true">{product.logo ? <img src={product.logo} alt="" /> : <span>VL<i>.</i></span>}</div>
            <div><StatusBadge status={product.status} /><p className="product-value">{product.valueProposition}</p></div>
          </div>
          <div className="content-cards two">
            <article className="content-card"><h2>The problem</h2><p>{product.problem}</p></article>
            <article className="content-card"><h2>Who it’s for</h2><ul>{product.users.map((user) => <li key={user}>{user}</li>)}</ul></article>
          </div>
          <article className="content-card"><h2>Key features</h2><ul className="check-list">{product.features.map((feature) => <li key={feature}><Check size={15} aria-hidden="true" /> {feature}</li>)}</ul></article>
          <article className="content-card">
            <h2>Screenshots and demo</h2>
            {product.media.length ? <div className="product-media">{product.media.map((item) => <img key={item.src} src={item.src} alt={item.alt} loading="lazy" />)}</div>
              : <p>Screenshots and a walkthrough will be added once they reflect a version people can actually use.</p>}
          </article>
          <div className="product-cta">
            <p>{product.status === "available" ? "Ready to get started?" : "Interested in early access or a pilot for your institution?"}</p>
            <Link className="button button-primary" to={`/contact?type=${product.cta.enquiryType}`} onClick={() => trackCorporateEvent("cta_click", { cta: "product_waitlist" })}>{product.cta.label} <ArrowUpRight size={16} aria-hidden="true" /></Link>
          </div>
        </div></section>
      </CorporatePage>
    </div>
  );
}

export function LabsProjectsRoute() {
  return (
    <LabsFrame path="/labs/projects" title="Projects and innovation.">
      <section className="content-section"><div className="content-shell">
        <SectionHeading kicker="PROJECTS / INNOVATION" title="Identify. Understand. Experiment. Build. Improve." copy="We publish project stories only once they are real and the people involved have approved them." />
        <Steps items={innovationPhilosophy} />
        <div className="content-cards">
          {[["AI for student development", "Help students understand strengths, identify skill gaps and prepare for opportunities."], ["Intelligent learning platforms", "Explore personalised and adaptive learning experiences."], ["AI-powered career preparation", "Help students prepare for interviews, improve communication and build industry-relevant capabilities."], ["AI-based skill assessment", "Use intelligent assessment to help learners understand what they know and where to improve."], ["AI application development", "Develop AI applications that address practical challenges across education and other domains."]].map(([title, text]) => (
            <article className="content-card" key={title}><h3>{title}</h3><p>{text}</p></article>
          ))}
        </div>
      </div></section>
    </LabsFrame>
  );
}

export function LabsInstitutionsRoute() {
  return (
    <LabsFrame path="/labs/institutions" title="For educational institutions.">
      <section className="content-section"><div className="content-shell">
        <SectionHeading kicker="FOR INSTITUTIONS" title="Bring practical AI learning to your campus." copy="Workshops, bootcamps, innovation programmes and industry collaboration — shaped around your students and calendar. Specific formats are confirmed per programme." />
        <div className="content-cards">
          {[["Workshops and bootcamps", "Hands-on sessions on Generative AI, machine learning, Python and AI tools."], ["Thinking programmes", "Design thinking, problem solving and critical thinking built into technical learning."], ["AI coaching pilot", "A pilot of our AI coaching platform (in development) for placement preparation, with coach dashboards for faculty."]].map(([title, text]) => (
            <article className="content-card" key={title}><h3>{title}</h3><p>{text}</p></article>
          ))}
        </div>
        <div className="product-cta"><p>Let’s talk about what would work for your institution.</p><Link className="button button-primary" to="/contact?type=student_training" onClick={() => trackCorporateEvent("cta_click", { cta: "institutions_contact" })}>Start a conversation <ArrowUpRight size={16} aria-hidden="true" /></Link></div>
      </div></section>
    </LabsFrame>
  );
}

// ---------------------------------------------------------------- Learning & HR
export function LearningRoute() {
  return (
    <>
      <Seo {...SEO["/learning"]} path="/learning" />
      <CorporatePage kicker="LEARNING & DEVELOPMENT" title="Beyond degrees. Beyond textbooks. Beyond expectations.">
        <section className="content-section"><div className="content-shell">
          <p className="content-lead">The professional world demands more than academic knowledge. Students need the ability to understand unfamiliar problems, apply technical concepts, collaborate with others and adapt to changing technologies. Our exclusive learning and development division is designed to bridge this gap.</p>
        </div></section>
        <Learning />
        <section className="content-section"><div className="content-shell">
          <SectionHeading kicker="LEARNING METHODOLOGY" title="Learn → Apply → Build → Present" />
          <dl className="content-values">{learningMethod.map(([stage, text]) => <div key={stage}><dt>{stage}</dt><dd>{text}</dd></div>)}</dl>
          <p className="content-note">Programme formats can include workshops, bootcamps, project-based learning, hackathons and mentoring. The formats on offer are confirmed for each programme — <Link to="/contact?type=student_training">ask us what’s available</Link>.</p>
        </div></section>
      </CorporatePage>
    </>
  );
}

export function HRRoute() {
  return (
    <>
      <Seo {...SEO["/hr-consulting"]} path="/hr-consulting" />
      <CorporatePage kicker="HR CONSULTING" title="People first. Processes smarter. Organisations stronger.">
        <section className="content-section"><div className="content-shell">
          <p className="content-lead">Every successful organisation needs the right people, effective processes and a clear approach to workforce management. We provide HR consulting and advisory support to help businesses streamline HR operations, improve employee experiences and establish scalable people-management practices.</p>
        </div></section>
        <HRConsulting />
        <section className="content-section"><div className="content-shell">
          <SectionHeading kicker="OUR APPROACH" title="Understand → Analyse → Recommend → Enable" />
          <Steps items={hrApproach} />
          <h2 className="content-subhead">Who we work with</h2>
          <ul className="check-list">{hrAudiences.map((item) => <li key={item}><Check size={15} aria-hidden="true" /> {item}</li>)}</ul>
          <div className="product-cta"><p>Tell us about your people processes.</p><Link className="button button-primary" to="/contact?type=hr_consulting" onClick={() => trackCorporateEvent("cta_click", { cta: "hr_contact" })}>Start a conversation <ArrowUpRight size={16} aria-hidden="true" /></Link></div>
        </div></section>
      </CorporatePage>
    </>
  );
}

// ---------------------------------------------------------------- Insights article
export function InsightArticleRoute() {
  const { slug } = useParams();
  const article = insightArticles.find((item) => item.slug === slug);
  if (!article || article.status === "draft") return <CorporateNotFound />;
  const url = `${SITE_URL}/insights/${article.slug}`;
  const indexable = isIndexable(article);
  const share = [
    ["LinkedIn", `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`],
    ["X", `https://twitter.com/intent/tweet?url=${encodeURIComponent(url)}&text=${encodeURIComponent(article.title)}`],
    ["WhatsApp", `https://wa.me/?text=${encodeURIComponent(`${article.title} ${url}`)}`],
    ["Email", `mailto:?subject=${encodeURIComponent(article.title)}&body=${encodeURIComponent(url)}`],
  ];
  const jsonLd = indexable ? { "@context": "https://schema.org", "@type": "Article", headline: article.title, description: article.summary, author: { "@type": "Person", name: article.author }, datePublished: article.publishedAt, mainEntityOfPage: url } : null;
  return (
    <>
      <Seo title={`${article.title} — Vidhwan Insights`} description={article.summary} path={`/insights/${article.slug}`} type="article" noindex={!indexable} jsonLd={jsonLd} />
      <CorporatePage kicker={`${article.category.toUpperCase()}${article.status === "sample" ? " · SAMPLE ARTICLE" : ""}`} title={article.title}>
        <article className="article-detail">
          <div className={`article-detail-visual ${article.color}`} role="img" aria-label={article.thumbnailAlt}><div className="article-art-shape"><span /><span /><span /></div></div>
          <div className="article-detail-copy">
            <p className="article-byline">{[article.author, article.publishedAt && new Date(article.publishedAt).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }), article.read].filter(Boolean).join(" · ")}</p>
            <p className="article-detail-lead">{article.summary}</p>
            {article.body.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
            {article.status === "sample" && <p className="content-note">Sample content for this website concept. It is not indexed by search engines.</p>}
            <div className="share-links" aria-label="Share this article">
              <span>Share:</span>
              {share.map(([label, href]) => <a key={label} href={href} target="_blank" rel="noreferrer noopener" onClick={() => trackCorporateEvent("article_engagement", { action: `share_${label.toLowerCase()}`, slug: article.slug })}>{label}</a>)}
            </div>
            <a className="text-link" href="/insights">Back to all insights <ArrowRight size={15} aria-hidden="true" /></a>
          </div>
        </article>
      </CorporatePage>
    </>
  );
}

// ---------------------------------------------------------------- legal & 404
export function LegalRoute({ terms = false }) {
  const path = terms ? "/terms" : "/privacy";
  return (
    <>
      <Seo {...SEO[path]} path={path} />
      <CorporatePage kicker="LEGAL" title={terms ? "Terms & Conditions" : "Privacy Policy"}>
        <article className="legal-copy">
          <p className="legal-updated">Draft for review — to be approved by legal counsel before launch. Company details are added once confirmed.</p>
          {terms ? (
            <>
              <h2>Using this website</h2><p>This website describes the services of {company.registeredName}. Content is provided for general information and may change.</p>
              <h2>Products and services</h2><p>Product status is shown as In development, Beta or Available. A product is only described as available when people can actually use it. Nothing on this website guarantees a particular learning, placement or business outcome.</p>
              <h2>Intellectual property</h2><p>Text, graphics and logos on this website belong to {company.registeredName} unless stated otherwise.</p>
              <h2>Contact</h2><p>Questions about these terms can be sent through the <a href="/contact">contact form</a>.</p>
            </>
          ) : (
            <>
              <h2>What we collect on this website</h2><p>When you send an enquiry we receive your name, email address, optional phone number, optional organisation, enquiry type and message. We use these only to reply to you.</p>
              <h2>Analytics</h2><p>With your permission we use Google Analytics 4 to understand which pages are useful. Analytics never receives what you type into forms. You can change your choice at any time with “Cookie settings” in the footer.</p>
              <h2>Learning products</h2><p>The Vidhwan learning platform is a separate service with its own <a href={`${import.meta.env.VITE_COACH_APP_URL || ""}/legal/privacy`}>privacy notice</a>, which explains how student information is collected, used and protected, including AI features and the extra protections for learners under 18.</p>
              <h2>How long we keep enquiries</h2><p>We keep enquiries only as long as needed to respond and follow up, then delete them.</p>
              <h2>Your choices</h2><p>You can ask us to access, correct or delete your enquiry details through the <a href="/contact">contact form</a>.</p>
            </>
          )}
          {company.confirmedDetails.registeredOffice && <p><strong>Registered office:</strong> {company.confirmedDetails.registeredOffice}</p>}
        </article>
      </CorporatePage>
    </>
  );
}

export function CorporateNotFound() {
  return (
    <>
      <Seo title="Page not found — Vidhwan Techno Solution" description="This page could not be found." path="/404" noindex />
      <CorporatePage kicker="404" title="We couldn’t find that page.">
        <section className="content-section"><div className="content-shell"><p className="content-lead">It may have moved. Try the <Link to="/">home page</Link> or <Link to="/contact">get in touch</Link>.</p></div></section>
      </CorporatePage>
    </>
  );
}
