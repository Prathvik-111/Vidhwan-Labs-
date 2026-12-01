import { useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import "./corporate.css";
import { About, Coaching, Contact, CorporatePage, CustomCursor, Footer, HRConsulting, Hero, Insights, Labs, Learning, Navigation, Philosophy, Pillars } from "./site.jsx";
import {
  AboutRoute, CorporateNotFound, HRRoute, InsightArticleRoute, LabsAboutRoute, LabsInstitutionsRoute, LabsProductRoute, LabsProductsRoute, LabsProjectsRoute, LabsRoute, LearningRoute, LegalRoute,
} from "./pages.jsx";
import { Seo, organisationJsonLd } from "./Seo.jsx";
import { ConsentBanner } from "./ConsentBanner.jsx";
import { trackPageView } from "./analytics.js";
import { SEO } from "./content.js";

const page = (element) => <><main id="main">{element}</main><Footer /></>;

/** Public, CMS-led corporate site. Never calls the coaching API (contract §1 product boundary). */
export default function CorporateApp() {
  const location = useLocation();
  useEffect(() => {
    const hash = window.location.hash;
    if (hash) requestAnimationFrame(() => document.querySelector(hash)?.scrollIntoView());
    else window.scrollTo(0, 0);
    trackPageView(location.pathname);
  }, [location.pathname]);

  return (
    <>
      <a href="#main" className="corporate-skip">Skip to main content</a>
      <CustomCursor />
      <Navigation />
      <Routes>
        <Route path="/" element={<><Seo {...SEO["/"]} path="/" jsonLd={organisationJsonLd} />{page(<><Hero /><Philosophy /><Pillars /><Labs /><Coaching /><Learning /><HRConsulting /><About /><Insights /><Contact /></>)}</>} />
        <Route path="/about" element={page(<AboutRoute />)} />
        <Route path="/labs" element={page(<LabsRoute />)} />
        <Route path="/labs/about" element={page(<LabsAboutRoute />)} />
        <Route path="/labs/products" element={page(<LabsProductsRoute />)} />
        <Route path="/labs/products/:slug" element={page(<LabsProductRoute />)} />
        <Route path="/labs/projects" element={page(<LabsProjectsRoute />)} />
        <Route path="/labs/institutions" element={page(<LabsInstitutionsRoute />)} />
        <Route path="/labs/learning" element={<Navigate to="/learning" replace />} />
        <Route path="/learning" element={page(<LearningRoute />)} />
        <Route path="/hr-consulting" element={page(<HRRoute />)} />
        <Route path="/hr" element={<Navigate to="/hr-consulting" replace />} />
        <Route path="/insights" element={<><Seo {...SEO["/insights"]} path="/insights" />{page(<CorporatePage kicker="THE THINKING ROOM" title="Ideas. Knowledge. Perspectives."><Insights /></CorporatePage>)}</>} />
        <Route path="/insights/:slug" element={page(<InsightArticleRoute />)} />
        <Route path="/contact" element={<><Seo {...SEO["/contact"]} path="/contact" />{page(<CorporatePage kicker="START A CONVERSATION" title="Every great idea begins with a conversation."><Contact /></CorporatePage>)}</>} />
        <Route path="/privacy" element={page(<LegalRoute />)} />
        <Route path="/terms" element={page(<LegalRoute terms />)} />
        <Route path="*" element={page(<CorporateNotFound />)} />
      </Routes>
      <ConsentBanner />
    </>
  );
}

