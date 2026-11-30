import {
  BrainCircuit,
  BriefcaseBusiness,
  CircleHelp,
  Compass,
  GraduationCap,
  Layers3,
  Lightbulb,
  MessageCircle,
  Search,
  Sparkles,
  Target,
} from "lucide-react";

export const pillars = [
  {
    number: "01",
    title: "AI & Technology Innovation",
    eyebrow: "VIDHWAN LABS",
    copy: "We turn emerging technology into thoughtful, intelligent experiences that move people forward.",
    icon: BrainCircuit,
    tone: "blue",
    tags: ["AI applications", "Intelligent experiences", "Emerging tech"],
    id: "labs",
  },
  {
    number: "02",
    title: "Learning & development",
    eyebrow: "GROW WITH PURPOSE",
    copy: "We help learners build practical skills, confidence and the curiosity to keep growing.",
    icon: GraduationCap,
    tone: "teal",
    tags: ["Technical training", "Future-ready skills", "Career readiness"],
    id: "learning",
  },
  {
    number: "03",
    title: "HR consulting",
    eyebrow: "PEOPLE, BETTER SUPPORTED",
    copy: "We help organisations build clearer people processes and more considered employee experiences.",
    icon: BriefcaseBusiness,
    tone: "violet",
    tags: ["HR operations", "Talent acquisition", "HRMS advisory"],
    id: "hr",
  },
];

export const coachingTracks = [
  { id: "placement", number: "01", name: "Placement prep", detail: "For the next big opportunity", icon: Target, color: "#2876b9", modules: ["Aptitude practice", "Coding & DSA", "Interview practice", "Resume feedback"] },
  { id: "school", number: "02", name: "School revision", detail: "Learn it. Understand it. Own it.", icon: GraduationCap, color: "#159c87", modules: ["Topic-wise quizzes", "AI explanations", "Revision planning", "Progress insights"] },
  { id: "adult", number: "03", name: "Skills & English", detail: "Find your voice, build your edge", icon: MessageCircle, color: "#8b78df", modules: ["Spoken English", "Vocabulary", "Speaking practice", "AI role-play"] },
  { id: "wellbeing", number: "04", name: "Wellbeing & habits", detail: "A thoughtful idea for tomorrow", icon: Sparkles, color: "#d18b53", future: true, modules: ["Future concept", "In development"] },
];

export const courseTopics = ["Artificial Intelligence & GenAI", "Machine Learning & Deep Learning", "Python Programming", "Prompt Engineering", "Large Language Models", "Data Analytics", "Emerging Technology Trends"];

export const thinkingSkills = [
  { label: "Design thinking", icon: Compass, text: "Understand people, then imagine better possibilities." },
  { label: "Problem solving", icon: CircleHelp, text: "Turn complex challenges into clear next steps." },
  { label: "Critical thinking", icon: Search, text: "Question assumptions. Make considered decisions." },
  { label: "Logical thinking", icon: Layers3, text: "Connect ideas and build sound reasoning." },
  { label: "Creative thinking", icon: Lightbulb, text: "Make room for original ideas and new angles." },
];

export const hrServices = [
  ["HR Process Consulting", "Bring clarity and consistency to the way people processes work.", "process"],
  ["HRMS Advisory", "Make more informed decisions about HR systems and workflows.", "systems"],
  ["Recruitment & Talent", "Create a more thoughtful, structured approach to hiring.", "talent"],
  ["Employee Lifecycle", "Support people with considered processes at every stage.", "lifecycle"],
  ["Payroll Advisory", "Improve the clarity and coordination of payroll operations.", "payroll"],
  ["Policies & Performance", "Build practical frameworks that help teams do their best work.", "performance"],
];

export const insightArticles = [
  { category: "AI & Technology", read: "5 min read", title: "Making AI feel more human: the experience matters", excerpt: "A useful AI experience starts with the people it is meant to help.", color: "article-blue" },
  { category: "Student Development", read: "4 min read", title: "Confidence is a skill you can practise", excerpt: "Small, consistent moments of practice can change how learners show up.", color: "article-teal" },
  { category: "Problem Solving & Innovation", read: "6 min read", title: "Curiosity is a surprisingly practical tool", excerpt: "Better questions make space for better answers and unexpected ideas.", color: "article-orange" },
  { category: "HR & Workplace", read: "5 min read", title: "Designing people processes around real people", excerpt: "The best process is one that makes the human experience clearer.", color: "article-violet" },
  { category: "Projects & Events", read: "3 min read", title: "Learning by building: a sample project story", excerpt: "A sample story about turning a classroom concept into a small prototype.", color: "article-blue" },
];

export const companyValues = [
  ["Innovation", "Stay open to a better way."],
  ["Integrity", "Do the right thing, thoughtfully."],
  ["Learning", "Keep asking. Keep growing."],
  ["Empowerment", "Help people find their potential."],
  ["Impact", "Make the work mean something."],
];
