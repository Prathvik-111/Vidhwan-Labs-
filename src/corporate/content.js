// Corporate content in the shape of the CMS contract (contract §5). Replace with a headless CMS
// feed; the page components only read these shapes.
//
// Credibility guardrails (blueprint §11 / contract §1.1):
//  - Product status uses the controlled vocabulary in_development | beta | available and only
//    changes with owner approval. Nothing here is marked available.
//  - Authors, dates, clients, certifications and outcomes are NEVER invented. Fields stay null
//    until the business supplies verified values, and null fields are simply not rendered.

const env = import.meta.env ?? {};
export const SITE_URL = (env.VITE_SITE_URL || "https://vidhwan.com").replace(/\/+$/, "");
export const COACH_APP_URL = (env.VITE_COACH_APP_URL || "").replace(/\/+$/, "");
export const LABS_URL = env.VITE_LABS_URL || "/labs";

/** Company facts: render only when confirmed (blueprint launch checklist). */
export const company = {
  // Legal entity name for terms/copyright. Set VITE_COMPANY_LEGAL_NAME if it differs from the brand.
  registeredName: env.VITE_COMPANY_LEGAL_NAME || "Vidhwan Techno Solutions",
  confirmedDetails: {
    registeredOffice: env.VITE_COMPANY_ADDRESS || null,
    businessEmail: env.VITE_COMPANY_EMAIL || null,
    phone: env.VITE_COMPANY_PHONE || null,
  },
  founders: [], // { name, role, photo, photoAlt, consentRecorded: true } — add only with recorded approval
  founderMessage: null,
};

export const STATUS_LABEL = { in_development: "In development", beta: "Beta", available: "Available" };

export const labsProducts = [
  {
    slug: "ai-coaching-platform",
    name: "Vidhwan AI Coaching Platform",
    logo: null,
    valueProposition: "One coaching engine that helps learners set a goal, find their gaps and practise with feedback — at their own pace.",
    problem: "Learners preparing for placements, board exams or spoken English often don't know where they stand or what to practise next, and personal coaching is expensive.",
    users: ["Engineering students preparing for placements", "School students revising for exams (with guardian consent)", "Adults learning spoken English"],
    features: ["Diagnostic assessment and topic-wise mastery", "Daily plan that fits the time you have", "Practice with hints and feedback that teach rather than give answers", "Progress view with transparent, explained scores", "Coach view for institutions"],
    media: [], // screenshots/demo added only when they reflect a real, accessible build
    status: "in_development",
    cta: { label: "Join the pilot waitlist", enquiryType: "ai_solutions" },
  },
];

export const labsSections = [
  { href: "/labs/about", label: "About Labs", description: "Our mission, approach and principles for building thoughtful AI." },
  { href: "/labs/products", label: "AI products", description: "Explore the learning products and tools being developed at Vidhwan Labs." },
  { href: "/learning", label: "Learning & Development", description: "Practical programmes that help students learn, apply, build and present." },
  { href: "/labs/projects", label: "Projects / Innovation", description: "Discover the problems and ideas guiding our innovation work." },
  { href: "/labs/institutions", label: "For institutions", description: "Workshops, bootcamps and collaboration opportunities for educational institutions." },
];

export const insightArticles = [
  { slug: "making-ai-feel-more-human", category: "AI & Technology", title: "Making AI feel more human: the experience matters", summary: "A useful AI experience starts with the people it is meant to help.", body: ["Good ideas rarely arrive fully formed. They grow through questions, small experiments and a willingness to learn from the people closest to the problem.", "In AI products, that means starting with the learner's real situation — their time, language and goals — before choosing a model or a feature."], author: null, publishedAt: null, thumbnailAlt: "Abstract blue shapes representing an AI concept", color: "article-blue", read: "5 min read", status: "sample" },
  { slug: "confidence-is-a-skill-you-can-practise", category: "Student Development", title: "Confidence is a skill you can practise", summary: "Small, consistent moments of practice can change how learners show up.", body: ["Confidence grows from evidence. Short, regular practice gives learners that evidence in small, manageable steps.", "A plan that fits the time someone actually has is more useful than an ambitious plan that gets abandoned."], author: null, publishedAt: null, thumbnailAlt: "Abstract teal shapes representing growth", color: "article-teal", read: "4 min read", status: "sample" },
  { slug: "curiosity-is-a-practical-tool", category: "Problem Solving & Innovation", title: "Curiosity is a surprisingly practical tool", summary: "Better questions make space for better answers and unexpected ideas.", body: ["Design thinking starts by understanding people before solving for them.", "Asking 'what problem are we really solving?' often saves more time than any shortcut."], author: null, publishedAt: null, thumbnailAlt: "Abstract orange shapes representing ideas", color: "article-orange", read: "6 min read", status: "sample" },
  { slug: "designing-people-processes-around-real-people", category: "HR & Workplace", title: "Designing people processes around real people", summary: "The best process is one that makes the human experience clearer.", body: ["HR processes work best when they are simple for the people using them every day.", "Before choosing an HRMS, map the current process, its gaps and the decisions it needs to support."], author: null, publishedAt: null, thumbnailAlt: "Abstract violet shapes representing people and process", color: "article-violet", read: "5 min read", status: "sample" },
  { slug: "learning-by-building", category: "Projects & Events", title: "Learning by building: a sample project story", summary: "A sample story about turning a classroom concept into a small prototype.", body: ["This is sample content showing how project stories will be presented once real, approved stories are available."], author: null, publishedAt: null, thumbnailAlt: "Abstract blue shapes representing a prototype", color: "article-blue", read: "3 min read", status: "sample" },
];

/** Only published articles with a verified author and date are indexable (contract §5, §13). */
export const isIndexable = (article) => article.status === "published" && Boolean(article.author) && Boolean(article.publishedAt);

export const pillarHeadlines = {
  labs: "Intelligence that solves real-world problems.",
  learning: "Building skills. Developing thinkers. Creating innovators.",
  hr: "People are the strength of every successful organisation.",
};

export const missionPoints = [
  "Develop accessible and impactful technology solutions.",
  "Empower students with future-ready skills and practical experience.",
  "Encourage problem-solving, design thinking and innovation.",
  "Help organisations improve HR processes through practical and technology-enabled solutions.",
  "Build meaningful collaborations with institutions, businesses and innovation ecosystems.",
];

export const learningMethod = [
  ["Learn", "Understand concepts and technologies."],
  ["Apply", "Solve exercises and practical challenges."],
  ["Build", "Develop real-world projects and prototypes."],
  ["Present", "Communicate solutions, demonstrate outcomes and receive feedback."],
];

export const hrApproach = ["Understand", "Analyse", "Recommend", "Enable"];
export const hrAudiences = ["Startups and emerging businesses", "SMEs", "Growing organisations", "Businesses digitising HR operations", "Organisations evaluating HRMS platforms"];
export const innovationPhilosophy = ["Identify", "Understand", "Experiment", "Build", "Improve"];

export const ENQUIRY_TYPES = [
  ["ai_solutions", "AI Solutions"],
  ["student_training", "Student Training"],
  ["hr_consulting", "HR Consulting"],
  ["partnership", "Partnership"],
  ["other", "Other"],
];

/** Per-route SEO (contract §13). Keyword themes from the blueprint. */
export const SEO = {
  "/": { title: "Vidhwan Techno Solutions — AI innovation, learning and HR consulting", description: "An innovation-led company building AI-driven solutions, future-ready student learning and practical HR consulting. Est. 2022." },
  "/about": { title: "About us — Vidhwan Techno Solutions", description: "Founded in 2022 by women entrepreneurs, Vidhwan Techno Solutions brings technology, people and possibilities together across AI innovation, learning and HR consulting." },
  "/labs": { title: "AI solutions for students — Vidhwan Labs", description: "Vidhwan Labs builds intelligent applications and AI-driven learning experiences for students. Think. Experiment. Innovate." },
  "/labs/about": { title: "Our AI innovation lab — Vidhwan Labs", description: "Vidhwan Labs' innovation lab is focused on practical, accessible AI." },
  "/labs/products": { title: "AI products for students — Vidhwan Labs", description: "AI products from Vidhwan Labs with their current status: in development, beta or available." },
  "/labs/projects": { title: "Projects and innovation — Vidhwan Labs", description: "How Vidhwan Labs approaches innovation: identify, understand, experiment, build and improve." },
  "/labs/institutions": { title: "For institutions — Vidhwan Labs", description: "Workshops, innovation programmes and AI learning collaborations for educational institutions." },
  "/learning": { title: "AI training for engineering students — Learning & Development", description: "Generative AI, machine learning, Python and problem-solving programmes for students. Learn, apply, build, present." },
  "/hr-consulting": { title: "HR consulting and HRMS advisory — Vidhwan Techno Solutions", description: "HR process consulting, HRMS advisory, recruitment, employee lifecycle and HR policy support for growing organisations." },
  "/insights": { title: "Insights — AI learning, placement preparation and design thinking", description: "Ideas and perspectives on AI, student development, problem solving and the workplace." },
  "/contact": { title: "Contact us — start a conversation with Vidhwan", description: "Enquiries from students, institutions, businesses and technology partners." },
  "/privacy": { title: "Privacy policy — Vidhwan Techno Solutions", description: "How this website handles enquiry details and analytics." },
  "/terms": { title: "Terms and conditions — Vidhwan Techno Solutions", description: "Terms for using the Vidhwan Techno Solutions website." },
};
