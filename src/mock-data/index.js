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
    copy: "Through Vidhwan Labs, we develop AI-powered applications and intelligent digital experiences, especially for student development.",
    icon: BrainCircuit,
    tone: "blue",
    tags: ["AI applications", "Intelligent experiences", "Emerging tech"],
    id: "labs",
  },
  {
    number: "02",
    title: "Learning & Development",
    eyebrow: "GROW WITH PURPOSE",
    copy: "We equip students with emerging technology skills, practical projects, problem-solving and design thinking.",
    icon: GraduationCap,
    tone: "teal",
    tags: ["Technical training", "Future-ready skills", "Career readiness"],
    id: "learning",
  },
  {
    number: "03",
    title: "HR Consulting",
    eyebrow: "PEOPLE, BETTER SUPPORTED",
    copy: "We help organisations streamline HR operations, strengthen people practices and make informed HR technology decisions.",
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

export const courseTopics = ["Artificial Intelligence and Generative AI", "Machine Learning and Deep Learning", "Python Programming and AI Application Development", "Prompt Engineering, Large Language Models and AI Tools", "Data Analytics and Intelligent Applications", "Emerging Technology Trends"];

export const thinkingSkills = [
  { label: "Design thinking", icon: Compass, text: "Understand users, identify meaningful problems and develop human-centred solutions." },
  { label: "Problem solving", icon: CircleHelp, text: "Break complex challenges into manageable components and develop structured solutions." },
  { label: "Critical thinking", icon: Search, text: "Question assumptions, evaluate information and make informed decisions." },
  { label: "Logical & analytical thinking", icon: Layers3, text: "Identify patterns, reason systematically and approach unfamiliar challenges." },
  { label: "Creative thinking & innovation", icon: Lightbulb, text: "Encourage experimentation, out-of-the-box ideas and unconventional approaches." },
];

export const hrServices = [
  ["HR Process Consulting", "Review existing HR processes, identify operational gaps and develop structured workflows.", "process"],
  ["HRMS Advisory & Implementation Support", "Help organisations evaluate, select and adopt HR technology platforms based on business requirements.", "systems"],
  ["Recruitment & Talent Acquisition", "Support structured recruitment practices and talent acquisition processes.", "talent"],
  ["Employee Lifecycle Management", "Improve onboarding, documentation, employee records, transfers and separation processes.", "lifecycle"],
  ["Payroll & HR Operations Advisory", "Review payroll processes, HR administration and operational coordination.", "payroll"],
  ["HR Policies & Documentation", "Assist with HR policies, employee handbooks, SOPs and process documentation.", "process"],
  ["Performance & Employee Engagement", "Support performance management frameworks and employee engagement initiatives.", "performance"],
];

export const companyValues = [
  ["Innovation", "Continuously explore better ways of solving problems."],
  ["Integrity", "Act with transparency, accountability and responsibility."],
  ["Learning", "Embrace curiosity, experimentation and continuous improvement."],
  ["Empowerment", "Unlock the potential of individuals and organisations."],
  ["Impact", "Create measurable value through meaningful work."],
];
