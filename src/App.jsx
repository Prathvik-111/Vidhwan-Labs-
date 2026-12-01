import { useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  ArrowDown, ArrowDownRight, ArrowRight, ArrowUpRight, BrainCircuit,
  Check, ChevronDown, ChevronLeft, ChevronRight,
  CircleHelp, Code2, Compass, GraduationCap, Layers3, Lightbulb,
  Menu, MessageCircle, Network, Search, Send, Settings,
  Sparkles, Target, Users, X, BookOpen, ClipboardCheck, ChartNoAxesColumn,
  LayoutDashboard, UserRound, ShieldCheck, Building2, Cpu, CalendarDays,
  Download, Bell, MessageSquareText, Play, RotateCcw,
} from "lucide-react";
import {
  coachingTracks,
  companyValues,
  courseTopics,
  hrServices,
  insightArticles,
  pillars,
  thinkingSkills,
} from "./mock-data/index.js";

function useReveal() {
  const reduced = useReducedMotion();
  return {
    initial: reduced ? false : { opacity: 0, y: 24 },
    whileInView: { opacity: 1, y: 0 },
    viewport: { once: true, amount: 0.18 },
    transition: { duration: reduced ? 0 : 0.65, ease: [0.22, 1, 0.36, 1] },
  };
}

function Wordmark({ dark = false }) {
  return (
    <a className={`wordmark ${dark ? "wordmark-dark" : ""}`} href="/" aria-label="Vidhwan Techno Solution home">
      <span className="wordmark-name">vidhwan<span>.</span></span>
      <span className="wordmark-sub">TECHNO SOLUTION</span>
    </a>
  );
}

function CustomCursor() {
  useEffect(() => {
    if (!window.matchMedia("(pointer: fine)").matches || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;

    const cursor = document.createElement("div");
    cursor.className = "custom-cursor";
    cursor.innerHTML = '<span class="cursor-ring"></span><span class="cursor-core"></span><span class="cursor-hand">⌖</span>';
    document.body.appendChild(cursor);

    let x = window.innerWidth / 2;
    let y = window.innerHeight / 2;
    let frame = 0;

    const move = (event) => {
      x = event.clientX;
      y = event.clientY;
      if (!frame) frame = requestAnimationFrame(() => {
        cursor.style.transform = `translate3d(${x}px,${y}px,0)`;
        frame = 0;
      });
    };
    const updateTarget = (event) => {
      const target = event.target.closest("a, button, [role='button'], input, select, textarea");
      const isText = event.target.closest("input, textarea, [contenteditable='true']");
      cursor.classList.toggle("cursor-interactive", Boolean(target));
      cursor.classList.toggle("cursor-card", Boolean(event.target.closest(".pillar-card, .hr-service, .article-card, .skill-card")));
      cursor.classList.toggle("cursor-text", Boolean(isText));
    };
    const click = (event) => {
      const ripple = document.createElement("span");
      ripple.className = "cursor-ripple";
      ripple.style.left = `${event.clientX}px`;
      ripple.style.top = `${event.clientY}px`;
      document.body.appendChild(ripple);
      window.setTimeout(() => ripple.remove(), 650);
    };

    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerover", updateTarget, { passive: true });
    window.addEventListener("pointerdown", click, { passive: true });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerover", updateTarget);
      window.removeEventListener("pointerdown", click);
      cursor.remove();
    };
  }, []);
  return null;
}

function Button({ children, href, secondary = false, onClick, className = "" }) {
  const Tag = href ? "a" : "button";
  const handlePointerMove = (event) => {
    if (event.pointerType !== "mouse" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - bounds.left) / bounds.width - 0.5) * 5;
    const y = ((event.clientY - bounds.top) / bounds.height - 0.5) * 5;
    event.currentTarget.style.setProperty("--mag-x", `${x}px`);
    event.currentTarget.style.setProperty("--mag-y", `${y}px`);
  };
  const resetPointer = (event) => {
    event.currentTarget.style.setProperty("--mag-x", "0px");
    event.currentTarget.style.setProperty("--mag-y", "0px");
  };
  return (
    <Tag href={href} onClick={onClick} onPointerMove={handlePointerMove} onPointerLeave={resetPointer} className={`button ${secondary ? "button-secondary" : "button-primary"} ${className}`}>
      {children}<ArrowUpRight size={16} strokeWidth={2} />
    </Tag>
  );
}

function SectionHeading({ kicker, title, copy, light = false, centered = false }) {
  return (
    <div className={`section-heading ${light ? "heading-light" : ""} ${centered ? "heading-centered" : ""}`}>
      {kicker && <p className="eyebrow"><span className="eyebrow-dot" />{kicker}</p>}
      <h2>{title}</h2>
      {copy && <p className="section-copy">{copy}</p>}
    </div>
  );
}

function DotMatrixBackground() {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const background = canvas?.parentElement;
    const context = canvas?.getContext("2d", { alpha: true });
    if (!canvas || !background || !context) return undefined;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const finePointer = window.matchMedia("(pointer: fine)");
    const pointerTarget = { x: 0, y: 0, active: false };
    const pointer = { x: 0, y: 0 };
    let pointerWasActive = false;
    const particles = [];
    let width = 0;
    let height = 0;
    let pixelRatio = 1;
    let animationFrame = 0;
    let lastFrameTime = 0;
    let animationTime = 0;
    let isReducedMotion = reducedMotion.matches;
    let isVisible = true;
    let pointerListening = false;
    let frameInterval = finePointer.matches ? 1000 / 60 : 1000 / 30;

    const resize = () => {
      const bounds = background.getBoundingClientRect();
      width = bounds.width;
      height = bounds.height;
      pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

      const spacing = Math.max(25, Math.sqrt((width * height) / 1550));
      const columns = Math.ceil(width / spacing) + 1;
      const rows = Math.ceil(height / spacing) + 1;
      particles.length = 0;
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const index = row * columns + column;
          const seed = Math.sin(index * 127.1 + row * 311.7) * 43758.5453;
          const variation = seed - Math.floor(seed);
          const seed2 = Math.cos(index * 269.5 + row * 183.3) * 28473.1093;
          const variation2 = seed2 - Math.floor(seed2);

          particles.push({
            x: column * spacing,
            y: row * spacing,
            phaseX: variation * Math.PI * 2,
            phaseY: variation2 * Math.PI * 2,
            speedMult: 0.85 + variation * 0.3,
            shade: Math.floor(variation * 3),
            offsetX: 0,
            offsetY: 0,
          });
        }
      }

      draw(animationTime, isReducedMotion);
    };

    const draw = (timestamp, staticFrame = false) => {
      if (!context || !width || !height) return;
      const time = staticFrame ? 0 : timestamp / 1000;
      const easing = staticFrame ? 0 : 0.15;

      if (pointerTarget.active && !staticFrame) {
        if (!pointerWasActive) {
          pointer.x = pointerTarget.x;
          pointer.y = pointerTarget.y;
          pointerWasActive = true;
        } else {
          pointer.x += (pointerTarget.x - pointer.x) * 0.22;
          pointer.y += (pointerTarget.y - pointer.y) * 0.22;
        }
      } else {
        pointerWasActive = false;
      }

      context.clearRect(0, 0, width, height);
      const spacing = Math.max(25, Math.sqrt((width * height) / 1550));
      context.beginPath();
      for (let x = 0; x <= width; x += spacing) {
        context.moveTo(x, 0);
        context.lineTo(x, height);
      }
      for (let y = 0; y <= height; y += spacing) {
        context.moveTo(0, y);
        context.lineTo(width, y);
      }
      context.strokeStyle = "rgba(126,161,185,0.055)";
      context.lineWidth = 1;
      context.stroke();

      if (pointerTarget.active && !staticFrame) {
        const glowRadius = 200;
        const glow = context.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, glowRadius);
        glow.addColorStop(0, "rgba(101,214,194,0.12)");
        glow.addColorStop(0.45, "rgba(101,214,194,0.04)");
        glow.addColorStop(1, "rgba(101,214,194,0)");
        context.fillStyle = glow;
        context.fillRect(pointer.x - glowRadius, pointer.y - glowRadius, glowRadius * 2, glowRadius * 2);
      }

      const palette = ["101,214,194", "126,171,199", "174,204,217"];
      for (const particle of particles) {
        const tX = time * 0.65 * particle.speedMult;
        const tY = time * 0.55 * particle.speedMult;

        const driftX = staticFrame ? 0 :
          Math.sin(tX + particle.phaseX) * (2.2 + particle.shade * 0.6) +
          Math.cos(particle.y * 0.015 + time * 0.45) * 1.2;

        const driftY = staticFrame ? 0 :
          Math.cos(tY + particle.phaseY) * (2.2 + particle.shade * 0.6) +
          Math.sin(particle.x * 0.015 - time * 0.5) * 1.2;

        let targetX = 0;
        let targetY = 0;
        let influence = 0;

        if (pointerTarget.active && !staticFrame) {
          const deltaX = pointer.x - particle.x;
          const deltaY = pointer.y - particle.y;
          const distance = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
          const radius = 220;

          if (distance < radius && distance > 0) {
            const normDist = 1 - distance / radius;
            influence = normDist * normDist;

            const innerRadius = 110;
            let radialForce = 0;
            if (distance < innerRadius) {
              const innerNorm = 1 - distance / innerRadius;
              const ripple = Math.sin(distance * 0.045 - time * 3.0) * 2.0;
              radialForce = (17.0 + ripple) * (innerNorm * innerNorm);
            } else {
              const outerNorm = Math.sin(((distance - innerRadius) / (radius - innerRadius)) * Math.PI);
              radialForce = -9.0 * outerNorm;
            }

            const radialX = (deltaX / distance) * radialForce;
            const radialY = (deltaY / distance) * radialForce;

            const swirlStrength = Math.sin(normDist * Math.PI) * 9.5;
            const swirlX = (-deltaY / distance) * swirlStrength;
            const swirlY = (deltaX / distance) * swirlStrength;

            targetX = radialX + swirlX;
            targetY = radialY + swirlY;
          }
        }

        if (staticFrame) {
          particle.offsetX = 0;
          particle.offsetY = 0;
        } else {
          particle.offsetX += (targetX - particle.offsetX) * easing;
          particle.offsetY += (targetY - particle.offsetY) * easing;
        }
        const wave = staticFrame ? 0 : Math.sin(time * 0.8 + particle.phaseX) * 0.12;
        const opacity = Math.min(0.85, 0.24 + particle.shade * 0.06 + wave + influence * 0.18);
        const radius = 0.85 + particle.shade * 0.12 + influence * 0.32;
        context.beginPath();
        context.arc(
          particle.x + driftX + particle.offsetX,
          particle.y + driftY + particle.offsetY,
          radius,
          0,
          Math.PI * 2,
        );
        context.fillStyle = `rgba(${palette[particle.shade]},${opacity})`;
        context.fill();
      }
    };

    const animate = (timestamp) => {
      if (isReducedMotion || !isVisible) return;
      if (timestamp - lastFrameTime >= frameInterval) {
        animationTime += Math.min(timestamp - lastFrameTime || frameInterval, 50);
        lastFrameTime = timestamp;
        draw(animationTime);
      }
      animationFrame = window.requestAnimationFrame(animate);
    };

    const updatePointer = (event) => {
      if (event.pointerType && event.pointerType !== "mouse") return;
      const bounds = background.getBoundingClientRect();
      const inside = event.clientX >= bounds.left && event.clientX <= bounds.right
        && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
      pointerTarget.active = inside;
      if (inside) {
        pointerTarget.x = event.clientX - bounds.left;
        pointerTarget.y = event.clientY - bounds.top;
      }
    };

    const clearPointer = (event) => {
      if (!event.relatedTarget) pointerTarget.active = false;
    };
    const setPointerListeners = () => {
      const shouldListen = finePointer.matches && !isReducedMotion;
      if (shouldListen === pointerListening) return;
      pointerListening = shouldListen;
      if (pointerListening) {
        window.addEventListener("pointermove", updatePointer, { passive: true });
        window.addEventListener("pointerout", clearPointer);
      } else {
        window.removeEventListener("pointermove", updatePointer);
        window.removeEventListener("pointerout", clearPointer);
        pointerTarget.active = false;
      }
    };
    const updateMotionPreference = () => {
      isReducedMotion = reducedMotion.matches;
      setPointerListeners();
      window.cancelAnimationFrame(animationFrame);
      if (isReducedMotion || !isVisible) {
        draw(animationTime, true);
      } else {
        animationFrame = window.requestAnimationFrame(animate);
      }
    };
    const updatePointerPreference = () => {
      frameInterval = finePointer.matches ? 1000 / 60 : 1000 / 30;
      setPointerListeners();
    };

    const resizeObserver = new ResizeObserver(resize);
    const visibilityObserver = new IntersectionObserver(([entry]) => {
      isVisible = entry.isIntersecting;
      window.cancelAnimationFrame(animationFrame);
      if (isVisible && !isReducedMotion) {
        animationFrame = window.requestAnimationFrame(animate);
      } else {
        draw(animationTime, true);
      }
    });
    resizeObserver.observe(background);
    visibilityObserver.observe(background);
    reducedMotion.addEventListener("change", updateMotionPreference);
    finePointer.addEventListener("change", updatePointerPreference);
    setPointerListeners();
    resize();
    if (!isReducedMotion) animationFrame = window.requestAnimationFrame(animate);

    return () => {
      window.cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      visibilityObserver.disconnect();
      window.removeEventListener("pointermove", updatePointer);
      window.removeEventListener("pointerout", clearPointer);
      reducedMotion.removeEventListener("change", updateMotionPreference);
      finePointer.removeEventListener("change", updatePointerPreference);
    };
  }, []);

  return (
    <div className="dot-matrix-background" aria-hidden="true">
      <canvas ref={canvasRef} className="dot-matrix-canvas" />
    </div>
  );
}

const binaryParticles = [
  { left: "5%", top: "-10%", fromX: "-40px", fromY: "-30px", delay: "0s", digits: "0101" },
  { left: "28%", top: "-15%", fromX: "10px", fromY: "-35px", delay: ".12s", digits: "1100" },
  { left: "62%", top: "-12%", fromX: "-15px", fromY: "-32px", delay: ".2s", digits: "0010" },
  { left: "92%", top: "8%", fromX: "35px", fromY: "-20px", delay: ".08s", digits: "1011" },
  { left: "-4%", top: "42%", fromX: "-42px", fromY: "0px", delay: ".24s", digits: "0011" },
  { left: "102%", top: "38%", fromX: "40px", fromY: "10px", delay: ".16s", digits: "1001" },
  { left: "8%", top: "88%", fromX: "-25px", fromY: "30px", delay: ".3s", digits: "0110" },
  { left: "35%", top: "105%", fromX: "5px", fromY: "35px", delay: ".38s", digits: "1010" },
  { left: "70%", top: "98%", fromX: "20px", fromY: "32px", delay: ".26s", digits: "1101" },
  { left: "94%", top: "78%", fromX: "35px", fromY: "22px", delay: ".34s", digits: "0100" },
  { left: "48%", top: "-18%", fromX: "0px", fromY: "-40px", delay: ".15s", digits: "1110" },
  { left: "82%", top: "-8%", fromX: "25px", fromY: "-25px", delay: ".22s", digits: "0001" },
  { left: "-2%", top: "72%", fromX: "-35px", fromY: "20px", delay: ".28s", digits: "1010" },
  { left: "18%", top: "102%", fromX: "-15px", fromY: "38px", delay: ".35s", digits: "0111" },
];

function BinaryTextReveal({
  lines = ["THE FUTURE", "BELONGS TO THOSE", "WHO THINK BEYOND"],
  highlights = ["THINK BEYOND"],
}) {
  const headingRef = useRef(null);
  const reducedMotion = useReducedMotion();
  const [started, setStarted] = useState(Boolean(reducedMotion));
  const [scrambleMap, setScrambleMap] = useState({});

  useEffect(() => {
    if (reducedMotion) {
      setStarted(true);
      return undefined;
    }

    const heading = headingRef.current;
    if (!heading || !("IntersectionObserver" in window)) {
      setStarted(true);
      return undefined;
    }

    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setStarted(true);
        observer.disconnect();
      }
    }, { threshold: 0.15 });

    observer.observe(heading);
    return () => observer.disconnect();
  }, [reducedMotion]);

  useEffect(() => {
    if (!started || reducedMotion) return undefined;

    const interval = setInterval(() => {
      const nextMap = {};
      lines.forEach((line, lineIndex) => {
        Array.from(line).forEach((char, charIndex) => {
          if (char !== " ") {
            const key = `${lineIndex}-${charIndex}`;
            nextMap[key] = Math.random() > 0.5 ? "1" : "0";
          }
        });
      });
      setScrambleMap(nextMap);
    }, 75);

    const timeout = setTimeout(() => {
      clearInterval(interval);
    }, 3600);

    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [started, reducedMotion]);

  const label = lines.join(" ");

  return (
    <div className="hero-headline-container">
      <div className="hero-headline-glow" />
      <h1 ref={headingRef} className={`hero-headline ${started ? "hero-headline-started" : ""}`} aria-label={label}>
        <span className="hero-headline-lines" aria-hidden="true">
          {lines.map((line, lineIndex) => (
            <span className="hero-headline-line" key={line}>
              {Array.from(line, (character, characterIndex) => {
                if (character === " ") {
                  return <span className="binary-glyph-space" key={`${lineIndex}-${characterIndex}`}>&nbsp;</span>;
                }
                const isHighlighted = highlights.some((word) => {
                  const start = line.indexOf(word);
                  return start >= 0 && characterIndex >= start && characterIndex < start + word.length;
                });
                const key = `${lineIndex}-${characterIndex}`;
                const binaryStart = 0.2 + lineIndex * 0.65 + characterIndex * 0.032;
                const revealStart = 1.25 + lineIndex * 0.75 + characterIndex * 0.055;
                const activeBinaryDigit = scrambleMap[key] || (characterIndex % 2 === 0 ? "1" : "0");

                return (
                  <span
                    className="binary-glyph"
                    key={key}
                    style={{
                      "--binary-delay": `${binaryStart}s`,
                      "--binary-duration": `${revealStart - binaryStart + 0.35}s`,
                      "--reveal-delay": `${revealStart}s`,
                    }}
                  >
                    <span className={`binary-glyph-final ${isHighlighted ? "hero-headline-highlight" : ""}`}>{character}</span>
                    <span className="binary-glyph-code">{activeBinaryDigit}</span>
                  </span>
                );
              })}
            </span>
          ))}
        </span>
        <span className="binary-particles" aria-hidden="true">
          {binaryParticles.map((particle, index) => (
            <span
              className="binary-particle"
              key={index}
              style={{
                left: particle.left,
                top: particle.top,
                "--from-x": particle.fromX,
                "--from-y": particle.fromY,
                "--particle-delay": particle.delay,
              }}
            >
              {particle.digits}
            </span>
          ))}
        </span>
      </h1>
    </div>
  );
}

function Navigation() {
  const [scrolled, setScrolled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [active, setActive] = useState("home");
  const location = useLocation();
  const links = [
    ["About us", "about", "/about"], ["AI solutions", "labs", "/labs"], ["Learning", "learning", "/learning"],
    ["HR consulting", "hr", "/hr-consulting"], ["Insights", "insights", "/insights"],
  ];

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 24);
      const sections = ["home", "about", "labs", "learning", "hr", "insights", "contact"];
      const current = sections.map((id) => document.getElementById(id)).filter(Boolean)
        .filter((element) => element.getBoundingClientRect().top <= 150)
        .pop();
      if (current) setActive(current.id);
    };
    window.addEventListener("scroll", handleScroll, { passive: true });
    handleScroll();
    return () => window.removeEventListener("scroll", handleScroll);
  }, [location.pathname]);

  const closeMenu = () => setMobileOpen(false);
  return (
    <header className={`site-header ${scrolled ? "header-scrolled" : ""}`}>
      <nav className="nav-shell" aria-label="Main navigation">
        <Wordmark dark={scrolled} />
        <div className="desktop-nav">
          <a className={location?.pathname === "/" ? "nav-active" : ""} href="/">Home</a>
          {links.map(([label, id, route]) => (
            <a key={id} href={route} className={location.pathname === route ? "nav-active" : active === id ? "nav-active" : ""}>{label}</a>
          ))}
          <a href="/contact" className={location.pathname === "/contact" ? "nav-active" : active === "contact" ? "nav-active" : ""}>Contact us</a>
          <Link to="/login" className="nav-cta" style={{ marginLeft: "6px", padding: "6px 12px", fontSize: "11px" }}>Login / Sign up</Link>
          <div className="nav-dropdown">
            <a href="/#pillars" className="nav-dropdown-trigger">What we do <ChevronDown size={13} /></a>
            <div className="dropdown-panel">
              {pillars.map(({ title, id, icon: Icon }) => <a key={id} href={id === "labs" ? "/labs" : id === "learning" ? "/learning" : "/hr-consulting"}><Icon size={16} />{title}<ArrowUpRight size={14} /></a>)}
            </div>
          </div>
        </div>
        <a href="/contact" className="nav-cta">Let’s collaborate <ArrowUpRight size={15} /></a>
        <button className="mobile-toggle" aria-label={mobileOpen ? "Close menu" : "Open menu"} aria-expanded={mobileOpen} onClick={() => setMobileOpen(!mobileOpen)}>
          {mobileOpen ? <X /> : <Menu />}
        </button>
      </nav>
      {mobileOpen && <div className="mobile-nav">
        {[["Home", "home", "/"], ...links, ["Contact us", "contact", "/contact"]].map(([label, id, route]) =>
          <a href={route || `#${id}`} key={id} onClick={closeMenu}>{label}<ArrowUpRight size={15} /></a>)}
        <Link to="/login" onClick={closeMenu}>Login / Sign up</Link>
        <Button href="/contact" onClick={closeMenu}>Let’s collaborate</Button>
      </div>}
    </header>
  );
}

function NeuralVisual() {
  const reducedMotion = useReducedMotion();
  const nodes = [
    [52, 13], [74, 22], [28, 29], [49, 37], [84, 48], [18, 54], [65, 66],
    [38, 76], [79, 84], [54, 91], [14, 81], [91, 29], [30, 11], [91, 67],
  ];
  const edges = [[0, 1], [0, 3], [0, 12], [1, 3], [1, 4], [1, 11], [2, 3], [2, 5], [2, 12], [3, 4], [3, 6], [3, 7], [4, 6], [4, 11], [4, 13], [5, 7], [5, 10], [6, 7], [6, 8], [6, 9], [6, 13], [7, 9], [7, 10], [8, 9], [8, 13], [11, 13]];
  return (
    <div className="neural-visual" aria-label="Abstract animated AI neural network" role="img">
      <div className="visual-orbit orbit-one" /><div className="visual-orbit orbit-two" />
      <div className="visual-glow" />
      <svg className="network-lines" viewBox="0 0 100 100" preserveAspectRatio="none">
        {edges.map(([a, b], index) => <line key={index} x1={nodes[a][0]} y1={nodes[a][1]} x2={nodes[b][0]} y2={nodes[b][1]} />)}
      </svg>
      {nodes.map(([x, y], i) => <motion.span key={i} className={`network-node node-${i % 4}`}
        style={{ left: `${x}%`, top: `${y}%` }}
        animate={reducedMotion ? undefined : { scale: [0.8, 1.2, 0.8], opacity: [0.52, 1, 0.52] }}
        transition={{ duration: reducedMotion ? 0 : 2.8 + (i % 3) * 0.6, repeat: reducedMotion ? 0 : Infinity, delay: i * 0.19 }} />)}
      <div className="visual-core"><BrainCircuit size={44} strokeWidth={1.3} /><span>Human potential<br />× intelligent tech</span></div>
      <div className="hero-node hero-node-ai"><a href="#labs" aria-label="Explore AI and technology"><BrainCircuit size={13} /><span>AI &amp; Technology</span></a></div>
      <div className="hero-node hero-node-learning"><a href="#learning" aria-label="Explore learning and development"><GraduationCap size={13} /><span>Learning &amp; Development</span></a></div>
      <div className="hero-node hero-node-hr"><a href="#hr" aria-label="Explore HR consulting"><Users size={13} /><span>HR Consulting</span></a></div>
      <div className="float-chip chip-one"><span className="chip-icon"><Sparkles size={14} /></span> Ideas, in motion</div>
      <div className="float-chip chip-two"><span className="status-pulse" /> Building what’s next</div>
      <div className="visual-coordinate">21° 08′ N&nbsp; / &nbsp;79° 05′ E</div>
    </div>
  );
}

function Hero() {
  const reveal = useReveal();
  return (
    <section className="hero-section" id="home" onPointerMove={(event) => {
      if (event.pointerType !== "mouse" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      event.currentTarget.style.setProperty("--pointer-x", `${event.clientX - bounds.left}px`);
      event.currentTarget.style.setProperty("--pointer-y", `${event.clientY - bounds.top}px`);
    }}>
      <DotMatrixBackground />
      <div className="hero-inner">
        <motion.div className="hero-content" {...reveal}>
          <div className="hero-label"><span className="status-pulse" /> INNOVATION, WITH INTENTION</div>
          <BinaryTextReveal />
          <p>We bring together technology, innovation and human potential to create meaningful impact.</p>
          <div className="hero-actions">
            <Button href="#pillars">Explore what we do</Button>
            <a className="text-link light-link" href="#contact">Let’s collaborate <ArrowRight size={16} /></a>
          </div>
        </motion.div>
        <motion.div className="hero-art" initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 1.1, delay: 0.2 }}>
          <NeuralVisual />
        </motion.div>
      </div>
      <div className="hero-footnote"><span>01</span><span className="footnote-line" /> A different kind of thinking</div>
      <a className="scroll-cue" href="#philosophy"><span>SCROLL TO EXPLORE</span><ArrowDown size={15} /></a>
      <div className="hero-index">VIDHWAN&nbsp; / &nbsp;EST. 2022</div>
    </section>
  );
}

function Philosophy() {
  const reveal = useReveal();
  return (
    <section className="philosophy-section section-pad" id="philosophy">
      <div className="philosophy-layout">
        <motion.div {...reveal} className="philosophy-intro">
          <p className="eyebrow"><span className="eyebrow-dot" /> OUR PHILOSOPHY</p>
          <h2>Think Beyond.<br /><span>Build Beyond.</span></h2>
        </motion.div>
        <motion.div {...reveal} className="philosophy-story">
          <p className="philosophy-lead">Progress begins with a better question.</p>
          <p>We believe meaningful progress happens when technical knowledge meets creativity, curiosity and the courage to solve real problems. That belief connects everything we do—from the tools we imagine to the people and organisations we help grow.</p>
          <a className="text-link" href="#about">Get to know us <ArrowRight size={16} /></a>
        </motion.div>
      </div>
      <div className="philosophy-steps">
        {[["01", "Stay curious", "Ask the question behind the question."], ["02", "Think clearly", "Make room for useful, human ideas."], ["03", "Make it matter", "Build with purpose and real-world value."]].map(([num, title, copy], i) => (
          <motion.div className="philosophy-step" key={num} {...reveal} transition={{ delay: i * 0.12, duration: 0.55 }}>
            <span className="step-number">{num}</span><div><h3>{title}</h3><p>{copy}</p></div><ArrowDownRight className="step-arrow" size={18} />
          </motion.div>
        ))}
      </div>
    </section>
  );
}

function Pillars() {
  const reveal = useReveal();
  return (
    <section className="pillars-section section-pad" id="pillars">
      <div className="pillars-top">
        <SectionHeading kicker="THREE WAYS TO MAKE AN IMPACT" title={<>Different disciplines.<br /><span>One bigger picture.</span></>} copy="A connected approach to the opportunities that shape tomorrow." />
        <span className="side-index">01 — 03<br />OUR FOCUS</span>
      </div>
      <div className="pillar-grid">
        {pillars.map(({ number, title, eyebrow, copy, icon: Icon, tone, tags, id }, i) => (
          <motion.article key={id} className={`pillar-card pillar-${tone}`} {...reveal} transition={{ delay: i * 0.1, duration: 0.6 }}>
            <div className="pillar-card-top"><span>{number} / 03</span><ArrowUpRight size={17} /></div>
            <div className="pillar-icon"><Icon size={25} strokeWidth={1.7} /></div>
            <p className="pillar-eyebrow">{eyebrow}</p>
            <h3>{title}</h3>
            <p className="pillar-copy">{copy}</p>
            <div className="pillar-tags">{tags.map((tag) => <span key={tag}>{tag}</span>)}</div>
            <a className="pillar-link" href={`#${id}`}>Discover more <ArrowRight size={15} /></a>
          </motion.article>
        ))}
      </div>
    </section>
  );
}

function Labs() {
  const [selected, setSelected] = useState(0);
  const reveal = useReveal();
  const areas = [
    ["AI for student development", "Make learning more personal, purposeful and full of possibility.", GraduationCap],
    ["Intelligent learning platforms", "Give every learner a clearer path through complex ideas.", Network],
    ["AI-powered career preparation", "Build confidence through guided practice and useful feedback.", Target],
    ["AI-based skill assessment", "Turn strengths and learning gaps into a more focused next step.", BrainCircuit],
    ["AI application development", "Explore practical applications of emerging technology.", Code2],
  ];
  return (
    <section className="labs-section section-pad" id="labs">
      <DotMatrixBackground />
      <div className="labs-orb orb-large" /><div className="labs-orb orb-small" />
      <div className="labs-layout">
        <motion.div className="labs-copy" {...reveal}>
          <p className="eyebrow eyebrow-dark"><span className="eyebrow-dot" /> MEET VIDHWAN LABS</p>
          <h2>Think.<br />Experiment.<br /><span>Innovate.</span></h2>
          <p className="labs-description">Vidhwan Labs is the technology innovation brand of Vidhwan Techno Solution, focused on building intelligent applications and AI-driven digital experiences.</p>
          <a className="text-link" href="#coaching">Explore the possibilities <ArrowRight size={16} /></a>
          <div className="labs-status"><span className="status-pulse" /> Exploring what’s possible <span>·</span> Product concepts in development</div>
        </motion.div>
        <motion.div className="labs-explorer" {...reveal}>
          <div className="explorer-top"><span>AREAS OF EXPLORATION</span><span>0{selected + 1} / 05</span></div>
          <div className="explorer-feature">
            <div className="explorer-feature-icon">{(() => { const Icon = areas[selected][2]; return <Icon size={23} />; })()}</div>
            <div><p>EXPLORING</p><h3>{areas[selected][0]}</h3><span>{areas[selected][1]}</span></div>
            <div className="explorer-arrows">
              <button onClick={() => setSelected((selected + areas.length - 1) % areas.length)} aria-label="Previous innovation area"><ChevronLeft size={17} /></button>
              <button onClick={() => setSelected((selected + 1) % areas.length)} aria-label="Next innovation area"><ChevronRight size={17} /></button>
            </div>
          </div>
          <div className="explorer-list">
            {areas.map(([name], i) => <button key={name} onClick={() => setSelected(i)} className={selected === i ? "explorer-active" : ""}>
              <span className="explorer-list-num">0{i + 1}</span><span>{name}</span><ArrowUpRight size={14} />
            </button>)}
          </div>
          <div className="labs-watermark">VL<span>.</span></div>
        </motion.div>
      </div>
    </section>
  );
}

function LearningActivityGraph({ trackName = "Placement prep" }) {
  const [tooltip, setTooltip] = useState(null);
  const weeks = 18;
  const days = 7;
  const activities = Array.from({ length: weeks * days }, (_, index) => {
    const score = (index * 7 + index * index * 3 + index * 11) % 19;
    return score === 0 ? 0 : score < 5 ? 1 : score < 10 ? 2 : score < 15 ? 3 : 4;
  });
  const months = [
    { label: "Jan", start: 0 }, { label: "Feb", start: 4 }, { label: "Mar", start: 8 },
    { label: "Apr", start: 13 }, { label: "May", start: 17 },
  ].filter((month) => month.start < weeks);
  const total = activities.reduce((sum, level) => sum + (level === 0 ? 0 : level * 2), 0);

  return (
    <div className="activity-graph-panel">
      <div className="activity-heading">
        <div><span>LEARNING ACTIVITY</span><strong>Your Learning Activity</strong></div>
        <p><strong>{total}</strong> activities · <span>Sample data</span></p>
      </div>
      <div className="activity-scroll" aria-label={`${trackName} learning activity contribution graph`}>
        <div className="activity-grid-wrap">
          <div className="activity-months">
            {months.map((month) => <span key={month.label} style={{ gridColumn: `${month.start + 1} / span 4` }}>{month.label}</span>)}
          </div>
          <div className="activity-grid-layout">
            <div className="activity-weekdays"><span>Mon</span><span>Wed</span><span>Fri</span></div>
            <div className="activity-grid" onMouseLeave={() => setTooltip(null)}>
              {Array.from({ length: weeks }, (_, week) => (
                <div className="activity-week" key={week}>
                  {Array.from({ length: days }, (_, day) => {
                    const index = week * days + day;
                    const level = activities[index];
                    const date = new Date(2026, 0, 5 + index);
                    const dateLabel = date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
                    const count = level * 2;
                    return (
                      <motion.button
                        type="button"
                        className={`activity-cell activity-level-${level}`}
                        key={day}
                        aria-label={`${dateLabel}: ${count} learning activities`}
                        onMouseEnter={(event) => setTooltip({ dateLabel, count, x: event.currentTarget.offsetLeft, y: event.currentTarget.offsetTop })}
                        onFocus={(event) => setTooltip({ dateLabel, count, x: event.currentTarget.offsetLeft, y: event.currentTarget.offsetTop })}
                        onBlur={() => setTooltip(null)}
                        whileHover={{ scale: 1.28, zIndex: 4 }}
                        transition={{ duration: 0.14 }}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
            {tooltip && <div className="activity-tooltip" style={{ left: tooltip.x + 12, top: tooltip.y - 7 }}>{tooltip.count === 0 ? "No activities" : `${tooltip.count} activities`} · {tooltip.dateLabel}</div>}
          </div>
        </div>
      </div>
      <div className="activity-legend"><span>Less</span>{[0, 1, 2, 3, 4].map((level) => <i key={level} className={`activity-level-${level}`} />)}<span>More</span></div>
    </div>
  );
}

function MasteryRing({ value = 72, label = "Weekly goal" }) {
  return <div className="mastery-wrap"><div className="mastery-ring" style={{ "--progress": `${value}%` }}><div><strong>{value}%</strong><span>complete</span></div></div><span className="mastery-label">{label}</span></div>;
}

function Dashboard({ track }) {
  const [plan, setPlan] = useState({
    warmup: "ready",
    focus: "ready",
  });
  const isSchool = track.id === "school";
  const isEnglish = track.id === "adult";
  const stats = isSchool ? ["5", "Algebra"] : isEnglish ? ["4", "Fluency"] : ["8", "Arrays"];
  return (
    <div className="dashboard-window">
      <div className="dashboard-topbar"><div className="dashboard-brand"><span className="dashboard-dot" /> your learning space</div><div className="dashboard-avatar">A</div></div>
      <div className="dashboard-content">
        <div className="dashboard-greeting"><div><span>MONDAY, 12 MAY · SAMPLE DATA</span><h3>Good morning, Alex <span>✦</span></h3><p>Ready to make progress today?</p></div><div className="readiness-pill"><Sparkles size={12} /> Readiness · Medium</div></div>
        <div className="dashboard-stats">
          <div className="dash-stat"><span>LEARNING ACTIVITY</span><strong>42</strong><small>Activities this period <span>↗</span></small></div>
          <div className="dash-stat"><span>SKILL MASTERY</span><strong>{stats[1]}</strong><small>72% · medium confidence <span>↗</span></small></div>
          <div className="dash-stat"><span>SESSIONS THIS WEEK</span><strong>{stats[0]}<small> / 10</small></strong><small>Building at your pace <span>↗</span></small></div>
        </div>
        <div className="dashboard-main-grid">
          <LearningActivityGraph trackName={track.name} />
          <div className="dash-panel mastery-panel"><span className="dash-panel-kicker">YOUR WEEKLY GOAL</span><MasteryRing value={72} /><span className="goal-note"><Check size={12} /> You're building a great rhythm</span></div>
        </div>
        <div className="dashboard-bottom">
          <div className="today-plan"><div><span>TODAY'S PLAN</span><a href="/platform/plan">View plan <ArrowUpRight size={12} /></a></div>
            <div className={`plan-row ${plan.warmup === "done" ? "plan-complete" : ""}`}>
              <button aria-label={plan.warmup === "done" ? "Completed warm-up" : "Mark warm-up complete"} onClick={() => setPlan((current) => ({ ...current, warmup: current.warmup === "done" ? "ready" : "done" }))}><Check size={11} /></button>
              <span><strong>Warm-up: quick practice</strong><small>Quick recall · 10 min</small></span>
              {plan.warmup !== "done" && <button className="plan-action" onClick={() => setPlan((current) => ({ ...current, warmup: "reschedule" }))}>Skip</button>}
            </div>
            <div className={`plan-row ${plan.focus === "done" ? "plan-complete" : ""}`}>
              <button aria-label={plan.focus === "done" ? "Completed focus activity" : "Mark focus activity complete"} onClick={() => setPlan((current) => ({ ...current, focus: current.focus === "done" ? "ready" : "done" }))}><Check size={11} /></button>
              <span><strong>{isSchool ? "Revise: algebra basics" : isEnglish ? "Practice: speaking confidence" : "Focus: arrays & strings"}</strong><small>{isSchool ? "Revision · 20 min" : "Recommended practice · 20 min"}</small></span>
              {plan.focus !== "done" && <button className="plan-action" onClick={() => setPlan((current) => ({ ...current, focus: "reschedule" }))}>Reschedule</button>}
            </div>
          </div>
          <div className="coach-message"><span className="coach-spark"><Sparkles size={15} /></span><div><span>YOUR AI COACH</span><p>“A little practice on {stats[1].toLowerCase()} could make your next session even stronger.”</p></div></div>
        </div>
      </div>
    </div>
  );
}

function Coaching() {
  const [selected, setSelected] = useState(coachingTracks[0]);
  const reveal = useReveal();
  const reducedMotion = useReducedMotion();
  return (
    <section className="coaching-section section-pad" id="coaching">
      <div className="coaching-header">
        <SectionHeading kicker="A VISION FOR PERSONALIZED LEARNING" title={<>One AI Coaching Platform.<br /><span>Multiple Learning Possibilities.</span></>} copy="An intelligent coaching experience designed to help learners set goals, explore their skills, identify learning gaps, practise with AI feedback and track progress. This platform is a concept in development—not a currently available product." />
        <span className="concept-badge"><span /> CONCEPT IN DEVELOPMENT</span>
      </div>
      <div className="track-tabs" role="tablist" aria-label="Learning categories">
        {coachingTracks.map((track) => <button role="tab" aria-selected={selected.id === track.id} key={track.id} onClick={() => setSelected(track)} className={selected.id === track.id ? "track-tab-active" : ""}>
          <span>{track.number}</span>{track.name}{track.future && <small>FUTURE</small>}
        </button>)}
      </div>
      <div className="track-content">
        <motion.div className="track-detail" key={selected.id} {...reveal}>
          <div className="track-icon" style={{ "--track-color": selected.color }}>{(() => { const Icon = selected.icon; return <Icon size={23} />; })()}</div>
          <p className="eyebrow">{selected.future ? "FUTURE DEVELOPMENT" : `LEARNING PATH ${selected.number}`}</p>
          <h3>{selected.name}</h3><p className="track-tagline">{selected.detail}</p>
          <ul>{selected.modules.map((item) => <li key={item}><span>{selected.future ? <Sparkles size={14} /> : <Check size={14} />}</span>{item}</li>)}</ul>
          {selected.future ? <p className="future-note">A future concept only. Not currently offered.</p> : <a className="text-link" href="/contact">Explore the concept <ArrowRight size={15} /></a>}
        </motion.div>
        <motion.div className="dashboard-stage" key={`dash-${selected.id}`} initial={reducedMotion ? false : { opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: reducedMotion ? 0 : 0.45 }}>
          <div className="dashboard-caption"><span><span className="caption-dot" /> INTERACTIVE PREVIEW</span><span>Sample learner data</span></div>
          <Dashboard track={selected} />
        </motion.div>
      </div>
    </section>
  );
}

function Learning() {
  const [activeSkill, setActiveSkill] = useState(0);
  const reveal = useReveal();
  return (
    <section className="learning-section section-pad" id="learning">
      <div className="learning-header">
        <SectionHeading kicker="LEARNING & DEVELOPMENT" title={<>Beyond Degrees.<br />Beyond Textbooks.<br /><span>Beyond Expectations.</span></>} copy="Build a practical foundation in the technologies shaping tomorrow—and the confidence to put it into action." />
        <div className="topic-cluster">{courseTopics.map((topic, i) => <motion.span key={topic} {...reveal} transition={{ delay: i * 0.06, duration: 0.45 }}><span className="topic-dot" />{topic}</motion.span>)}</div>
      </div>
      <div className="method-block">
        <div className="method-intro"><p className="eyebrow"><span className="eyebrow-dot" /> LEARNING, IN MOTION</p><p>Knowledge sticks when<br />you put it to work.</p></div>
        <div className="method-timeline">
          {["LEARN", "APPLY", "BUILD", "PRESENT"].map((stage, i) => <motion.div key={stage} className="timeline-stage" {...reveal} transition={{ delay: i * 0.12 }}>
            <span className="timeline-num">0{i + 1}</span><div className="timeline-node">{["01", "02", "03", "04"][i]}</div><strong>{stage}</strong><span className="timeline-arrow">{i < 3 && <ArrowRight size={15} />}</span>
          </motion.div>)}
        </div>
      </div>
      <div className="skills-header"><div><p className="eyebrow"><span className="eyebrow-dot" /> THINKING THAT TRAVELS</p><h3>Skills for every next step.</h3></div><span>Tap a card to explore</span></div>
      <div className="skill-cards">
        {thinkingSkills.map(({ label, icon: Icon, text }, i) => <motion.button key={label} className={`skill-card ${activeSkill === i ? "skill-card-active" : ""}`} onClick={() => setActiveSkill(i)} {...reveal} transition={{ delay: i * 0.07 }}>
          <span className="skill-icon"><Icon size={20} /></span><span className="skill-number">0{i + 1}</span><strong>{label}</strong>
          <span className="skill-explainer">{activeSkill === i ? text : "Explore this skill"} <ArrowUpRight size={13} /></span>
        </motion.button>)}
      </div>
      <p className="program-note">Programme content is illustrative; specific offerings depend on programme design.</p>
    </section>
  );
}

function HRConsulting() {
  const reveal = useReveal();
  return (
    <section className="hr-section section-pad" id="hr">
      <div className="hr-top">
        <div><SectionHeading kicker="HR CONSULTING" title={<>People First.<br />Processes Smarter.<br /><span>Organisations Stronger.</span></>} copy="Practical HR guidance for organisations ready to make their people processes work better—for everyone." /></div>
        <div className="hr-illustration" aria-hidden="true">
          <div className="hr-illustration-orbit" /><div className="hr-person person-a"><span /><i /></div><div className="hr-person person-b"><span /><i /></div><div className="hr-person person-c"><span /><i /></div>
          <div className="hr-note note-a"><Users size={15} /> People, considered</div><div className="hr-note note-b"><Layers3 size={15} /> Processes, aligned</div>
          <span className="hr-ill-label">BETTER, TOGETHER</span>
        </div>
      </div>
      <div className="hr-service-grid">
        {hrServices.map(([title, copy, id], i) => <motion.a key={title} className="hr-service" href="/contact" {...reveal} transition={{ delay: i * 0.08 }}>
          <div className={`hr-service-icon hr-${id}`}><span>{String(i + 1).padStart(2, "0")}</span></div>
          <h3>{title}</h3><p>{copy}</p><span className="hr-service-link">Explore service <ArrowUpRight size={14} /></span>
        </motion.a>)}
      </div>
    </section>
  );
}

function About() {
  const reveal = useReveal();
  return (
    <section className="about-section section-pad" id="about">
      <div className="about-top">
        <motion.div className="about-heading" {...reveal}>
          <p className="eyebrow eyebrow-dark"><span className="eyebrow-dot" /> A LITTLE ABOUT US</p>
          <h2>More Than a Company.<br /><span>A Vision to Create Impact.</span></h2>
        </motion.div>
        <motion.div className="about-story" {...reveal}>
          <p>Established in 2022, Vidhwan Techno Solution is an innovation-driven company bringing technology, learning and HR consulting together under one purpose: helping people and organisations move forward.</p>
          <p>Founded by women entrepreneurs, we believe diverse perspectives, practical learning and thoughtful innovation can open up new possibilities.</p>
        </motion.div>
      </div>
      <div className="about-timeline">
        <motion.div className="about-year" {...reveal}><span>OUR STORY</span><strong>2022<span>—</span></strong><p>Vidhwan Techno Solution is established.</p></motion.div>
        <motion.div className="about-purpose" {...reveal}>
          <div><span className="about-marker"><Target size={17} /></span><div><span>OUR VISION</span><p>A future where technology and human potential grow together.</p></div></div>
          <div><span className="about-marker"><Compass size={17} /></span><div><span>OUR MISSION</span><p>Make meaningful progress possible through innovation, learning and people-first thinking.</p></div></div>
        </motion.div>
      </div>
      <div className="values-row"><div className="values-title"><span>WHAT WE STAND FOR</span><strong>Five values.<br />One shared direction.</strong></div>
        {companyValues.map(([name, text], i) => <motion.div className="value-card" key={name} {...reveal} transition={{ delay: i * 0.08 }}><span>0{i + 1}</span><strong>{name}</strong><p>{text}</p></motion.div>)}
      </div>
    </section>
  );
}

function Insights() {
  const [category, setCategory] = useState("All stories");
  const [search, setSearch] = useState("");
  const [article, setArticle] = useState(null);
  const reducedMotion = useReducedMotion();
  const categories = ["All stories", ...new Set(insightArticles.map(({ category: cat }) => cat))];
  const results = useMemo(() => insightArticles.filter((item) =>
    (category === "All stories" || item.category === category) &&
    `${item.title} ${item.excerpt} ${item.category}`.toLowerCase().includes(search.toLowerCase())), [category, search]);
  const reveal = useReveal();
  return (
    <section className="insights-section section-pad" id="insights">
      <div className="insights-heading">
        <SectionHeading kicker="THE THINKING ROOM" title={<>Ideas to take<br /><span>with you.</span></>} copy="Perspectives on technology, learning, innovation and the people behind it." />
        <div className="insights-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search ideas..." aria-label="Search articles" />{search && <button aria-label="Clear search" onClick={() => setSearch("")}><X size={14} /></button>}</div>
      </div>
      <div className="insight-filters" aria-label="Filter articles">
        {categories.map((item) => <button key={item} className={category === item ? "filter-active" : ""} onClick={() => setCategory(item)}>{item}</button>)}
      </div>
      <div className="article-grid">
        {results.map((item, i) => <motion.button className="article-card" key={item.title} onClick={() => setArticle(item)} {...reveal} transition={{ delay: i * 0.08 }}>
          <div className={`article-art ${item.color}`}><span className="article-art-index">THINKING ROOM&nbsp; / &nbsp;0{i + 1}</span><div className="article-art-shape"><span /><span /><span /></div><ArrowUpRight className="article-art-arrow" size={18} /></div>
          <div className="article-meta"><span>{item.category}</span><span>{item.read}</span></div><h3>{item.title}</h3><p>{item.excerpt}</p><span className="article-read">Read the idea <ArrowRight size={14} /></span>
        </motion.button>)}
      </div>
      {results.length === 0 && <div className="no-results"><Search size={21} /><p>No stories match “{search}”. Try another search.</p></div>}
      <p className="sample-note">Sample content for this website concept.</p>
      {article && <div className="modal-backdrop" role="presentation" onClick={() => setArticle(null)}>
        <motion.div className="article-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" onClick={(event) => event.stopPropagation()} initial={reducedMotion ? false : { opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: reducedMotion ? 0 : 0.2 }}>
          <button className="modal-close" aria-label="Close article" onClick={() => setArticle(null)}><X size={19} /></button>
          <div className={`modal-art ${article.color}`}><span>{article.category} &nbsp; / &nbsp; SAMPLE CONTENT</span><div className="article-art-shape"><span /><span /><span /></div></div>
          <span className="modal-readtime">{article.read} · Sample article</span><h2 id="modal-title">{article.title}</h2><p>{article.excerpt}</p>
          <p>Good ideas rarely arrive fully formed. They grow through questions, small experiments and a willingness to learn from the people closest to the problem. That is where thoughtful progress begins.</p>
          <button className="modal-done" onClick={() => setArticle(null)}>Back to all ideas <ArrowRight size={15} /></button>
        </motion.div>
      </div>}
    </section>
  );
}

function Contact() {
  const [submitted, setSubmitted] = useState(false);
  const reveal = useReveal();
  const handleSubmit = (event) => {
    event.preventDefault();
    if (event.currentTarget.reportValidity()) setSubmitted(true);
  };
  return (
    <section className="contact-section section-pad" id="contact">
      <div className="contact-glow" />
      <div className="contact-layout">
        <motion.div className="contact-copy" {...reveal}>
          <p className="eyebrow eyebrow-dark"><span className="eyebrow-dot" /> START A CONVERSATION</p>
          <h2>Have an idea?<br /><span>Let’s make it happen.</span></h2>
          <p>Tell us what you’re thinking. We’d love to hear what you’re working towards.</p>
          <div className="contact-illustration" aria-hidden="true">
            <div className="contact-illustration-ring ring-a" /><div className="contact-illustration-ring ring-b" />
            <div className="contact-spark"><MessageCircle size={27} /></div><span className="contact-star star-a">✳</span><span className="contact-star star-b">✳</span>
            <span className="contact-illustration-caption">GOOD THINGS START WITH A HELLO</span>
          </div>
        </motion.div>
        <motion.div className="contact-form-wrap" {...reveal}>
          {submitted ? <div className="form-success" role="status"><div className="success-icon"><Check size={24} /></div><p className="eyebrow">DEMO FORM COMPLETE</p><h3>Thanks for reaching out.</h3><p>This frontend demo isn’t connected to an inbox, so your message hasn’t been sent. Connect a form service to receive enquiries.</p><button onClick={() => setSubmitted(false)}>Send another message <ArrowRight size={15} /></button></div> :
            <form className="contact-form" onSubmit={handleSubmit}>
              <div className="form-heading"><span>LET’S TALK</span><span>WE’LL TAKE IT FROM HERE <ArrowDownRight size={13} /></span></div>
              <label>Full name<input type="text" name="name" placeholder="How should we address you?" required minLength="2" autoComplete="name" /></label>
              <div className="form-row">
                <label>Email address<input type="email" name="email" placeholder="you@company.com" required autoComplete="email" /></label>
                <label>Organisation <span className="optional">(optional)</span><input type="text" name="organisation" placeholder="Where do you work?" autoComplete="organization" /></label>
              </div>
              <label>What would you like to explore?
                <select name="enquiry" defaultValue="" required><option value="" disabled>Select an enquiry type</option><option>AI & technology</option><option>Learning & development</option><option>HR consulting</option><option>Something else</option></select>
              </label>
              <label>Your message<textarea name="message" rows="3" placeholder="A little about what you have in mind..." required minLength="10" /></label>
              <div className="form-submit-row"><span>By sending this, you’re starting a conversation with us.</span><button type="submit">Send message <Send size={15} /></button></div>
            </form>}
        </motion.div>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="site-footer">
      <div className="footer-main">
        <div><Wordmark /><p>Technology, learning and people<br />— moving forward together.</p></div>
        <div className="footer-links"><span>EXPLORE</span><a href="/#about">About us</a><a href="/#labs">Vidhwan Labs</a><a href="/#learning">Learning & development</a><a href="/#hr">HR consulting</a></div>
        <div className="footer-links"><span>KEEP IN TOUCH</span><a href="/#insights">Insights</a><a href="/contact">Start a conversation <ArrowUpRight size={13} /></a><a href="/#home">Back to top ↑</a></div>
        <a className="footer-cta" href="/contact">Have a good<br />question? <ArrowUpRight size={19} /></a>
      </div>
      <div className="footer-bottom"><span>© 2026 Vidhwan Techno Solution</span><span>Thoughtfully moving forward.</span><span>Built on curiosity <span className="footer-heart">✳</span></span></div>
    </footer>
  );
}

function CorporatePage({ id, kicker, title, children }) {
  return (
    <main className="corporate-route">
      <section className="route-hero">
        <DotMatrixBackground />
        <p className="eyebrow eyebrow-dark"><span className="eyebrow-dot" /> {kicker}</p>
        <h1>{title}</h1>
        <div className="route-hero-orbit" aria-hidden="true"><span /><span /><span /></div>
      </section>
      <div id={id} className="route-content">{children}</div>
    </main>
  );
}

function AboutRoute() {
  return <CorporatePage kicker="VIDHWAN TECHNO SOLUTION" title="A vision to create impact."><About /></CorporatePage>;
}

function LabsRoute() {
  return <CorporatePage kicker="VIDHWAN LABS" title="Technology with human intention."><Labs /><Coaching /></CorporatePage>;
}

function LearningRoute() {
  return <CorporatePage kicker="LEARNING & DEVELOPMENT" title="Build skills for what comes next."><Learning /></CorporatePage>;
}

function HRRoute() {
  return <CorporatePage kicker="HR CONSULTING" title="People first. Processes smarter."><HRConsulting /></CorporatePage>;
}

function InsightArticleRoute() {
  const { slug } = useParams();
  const article = insightArticles.find((item) => item.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/, "") === slug);
  if (!article) return <Navigate to="/insights" replace />;
  return (
    <CorporatePage kicker={`${article.category} · SAMPLE ARTICLE`} title={article.title}>
      <article className="article-detail">
        <div className={`article-detail-visual ${article.color}`}><div className="article-art-shape"><span /><span /><span /></div></div>
        <div className="article-detail-copy">
          <p className="article-detail-lead">{article.excerpt}</p>
          <p>Good ideas rarely arrive fully formed. They grow through questions, thoughtful experiments and a willingness to learn from the people closest to the problem.</p>
          <p>At Vidhwan, we see progress as a continuous conversation between curiosity, practical action and the needs of real people.</p>
          <a className="text-link" href="/insights">Back to all insights <ArrowRight size={15} /></a>
        </div>
      </article>
    </CorporatePage>
  );
}

function LegalRoute({ terms = false }) {
  return (
    <CorporatePage kicker="LEGAL" title={terms ? "Terms & Conditions" : "Privacy Policy"}>
      <article className="legal-copy">
        <p className="legal-updated">Sample frontend policy · Not legal advice</p>
        <h2>{terms ? "Using this demo" : "Your privacy"}</h2>
        <p>{terms ? "This website is a frontend demonstration. Interactive experiences use mock data and do not represent a production service." : "This frontend prototype does not transmit submitted form or account details to a production backend."}</p>
        <h2>Mock data</h2>
        <p>Names, scores, learner activity and platform usage shown across the experience are illustrative sample data.</p>
        <h2>Contact</h2>
        <p>For questions about this prototype, use the public contact page. No official contact details are included here.</p>
      </article>
    </CorporatePage>
  );
}

function PlatformAuth({ mode = "login" }) {
  const navigate = useNavigate();
  const [submitted, setSubmitted] = useState(false);
  const copy = {
    login: ["Welcome back", "Continue your learning journey", "Log in"],
    signup: ["Create your account", "Start a more personal learning journey", "Create account"],
    forgot: ["Reset your password", "We’ll help you find a simple way back", "Send reset link"],
    reset: ["Choose a new password", "Use a strong, memorable password", "Reset password"],
    invite: ["You’re invited", "Accept your learning workspace invitation", "Accept invitation"],
  }[mode];
  return (
    <main className="auth-page">
      <a className="auth-brand" href="/"><span>vidhwan.</span><small>TECHNO SOLUTION</small></a>
      <div className="auth-card">
        {submitted ? <div className="auth-success"><div><Check size={24} /></div><p>DEMO ACTION COMPLETE</p><h1>{mode === "forgot" ? "Check your inbox" : "You’re ready to continue"}</h1><span>{mode === "forgot" ? "This mock flow would send a reset link." : "This is a frontend demo. No account or credentials were sent."}</span><button onClick={() => navigate("/app")}>Open learner dashboard <ArrowRight size={15} /></button></div> :
          <form onSubmit={(event) => { event.preventDefault(); setSubmitted(true); }}>
            <p className="auth-kicker">VIDHWAN LEARNING</p><h1>{copy[0]}</h1><p className="auth-copy">{copy[1]}</p>
            {(mode === "signup" || mode === "invite") && <label>Full name<input required minLength="2" placeholder="Alex Learner" /></label>}
            {mode !== "reset" && <label>Email address<input required type="email" placeholder="alex@example.com" /></label>}
            {(mode === "login" || mode === "signup" || mode === "reset" || mode === "invite") && <label>{mode === "reset" ? "New password" : "Password"}<input required type="password" minLength="8" placeholder="At least 8 characters" /></label>}
            {mode === "login" && <div className="auth-options"><label><input type="checkbox" /> Remember this device</label><Link to="/forgot-password">Forgot password?</Link></div>}
            <button className="auth-submit" type="submit">{copy[2]} <ArrowRight size={15} /></button>
            {mode === "login" ? <p className="auth-switch">New learner? <Link to="/signup">Create an account</Link></p> : <p className="auth-switch"><Link to="/login">Back to login</Link></p>}
          </form>}
      </div>
      <div className="auth-art" aria-hidden="true"><div className="auth-orbit orbit-a" /><div className="auth-orbit orbit-b" /><div className="auth-assistant"><BrainCircuit size={38} /><span>Ready to learn</span></div></div>
    </main>
  );
}

const platformNav = [
  ["Overview", "dashboard", LayoutDashboard],
  ["My learning plan", "plan", CalendarDays],
  ["Assessments", "assessment", ClipboardCheck],
  ["Practice", "quiz", CircleHelp],
  ["Coding", "coding", Code2],
  ["AI coach", "coach", MessageSquareText],
  ["Progress", "progress", ChartNoAxesColumn],
  ["Profile", "profile", UserRound],
  ["Settings", "settings", Settings],
];

function PlatformDashboard() {
  const [completed, setCompleted] = useState([]);
  const activities = [
    ["Warm-up aptitude", "Quantitative aptitude", "10 min", "Build confidence with a quick review"],
    ["DSA practice", "Arrays & strings", "25 min", "Recommended for your next coding milestone"],
    ["Interview simulation", "Communication", "15 min", "Practise explaining your approach"],
  ];
  return (
    <div className="platform-dashboard">
      <div className="platform-welcome">
        <div><p>MONDAY · SAMPLE LEARNER DATA</p><h1>Welcome back, Alex. <span>Your next breakthrough starts here.</span></h1></div>
        <a className="platform-primary" href="/platform/plan"><Play size={15} fill="currentColor" /> Continue learning</a>
      </div>
      <div className="platform-overview-grid">
        <section className="platform-card readiness-card">
          <div className="platform-card-heading"><div><span>READINESS</span><h2>Learning overview</h2></div><span className="confidence-note">Medium confidence</span></div>
          <div className="readiness-content"><MasteryRing value={72} label="Overall mastery" /><div><strong>Ready for your next challenge</strong><p>Your score reflects 8 recent activities. Low-confidence topics are marked for review.</p><div className="readiness-tags"><span>Arrays 82%</span><span>DBMS 68%</span><span>Reasoning 74%</span></div></div></div>
        </section>
        <section className="platform-card activity-card"><LearningActivityGraph trackName="Placement preparation" /></section>
      </div>
      <div className="platform-content-grid">
        <section className="platform-card daily-card">
          <div className="platform-card-heading"><div><span>TODAY</span><h2>Your learning plan</h2></div><a href="/platform/plan">View all <ArrowRight size={13} /></a></div>
          <div className="daily-list">
            {activities.map(([name, topic, time, reason], index) => {
              const isDone = completed.includes(index);
              return <motion.div layout className={`daily-item ${isDone ? "daily-item-done" : ""}`} key={name}>
                <button className="daily-check" aria-label={`Mark ${name} complete`} onClick={() => setCompleted((current) => current.includes(index) ? current.filter((item) => item !== index) : [...current, index])}>{isDone ? <Check size={14} /> : <span />}</button>
                <div><h3>{name}</h3><p>{topic} · {time}</p><small>{reason}</small></div>
                <span className="activity-status">{isDone ? "Completed" : "Ready"}</span>
              </motion.div>;
            })}
          </div>
        </section>
        <section className="platform-card coach-card">
          <div className="coach-character"><BrainCircuit size={28} /><span /><i /></div>
          <p>SIMULATED AI COACH · SAMPLE</p><h2>A small win for today</h2><blockquote>“Try a 10-minute array warm-up. It is a good match for your current goal.”</blockquote>
          <a href="/platform/coach">Ask your coach <MessageSquareText size={14} /></a>
        </section>
      </div>
      <div className="platform-bottom-grid">
        <section className="platform-card skill-card">
          <div className="platform-card-heading"><div><span>MASTERY</span><h2>Skills at a glance</h2></div></div>
          {[["Arrays", 82, "#159c87"], ["DBMS", 68, "#2876b9"], ["Verbal ability", 74, "#8b78df"], ["Networks", 57, "#d18b53"]].map(([name, value, color]) => <div className="mastery-row" key={name}><span>{name}</span><div><i style={{ width: `${value}%`, background: color }} /></div><strong>{value}%</strong></div>)}
          <p className="skill-explanation">Scores indicate readiness with medium confidence. A lower score suggests a useful review topic.</p>
        </section>
        <section className="platform-card recent-card">
          <div className="platform-card-heading"><div><span>RECENT</span><h2>Learning activities</h2></div></div>
          {[["Aptitude quiz", "Completed", "Yesterday"], ["DSA warm-up", "Completed", "2 days ago"], ["Resume review", "Needs review", "4 days ago"]].map(([name, status, time]) => <div className="recent-row" key={name}><span className={status === "Needs review" ? "recent-amber" : ""}>{status === "Needs review" ? <RotateCcw size={13} /> : <Check size={13} />}</span><div><strong>{name}</strong><small>{time}</small></div><em>{status}</em></div>)}
        </section>
      </div>
    </div>
  );
}

function GenericPlatformScreen({ page }) {
  const content = {
    plan: ["Your learning plan", "A clear next step, not a crowded schedule.", "Today", ["Aptitude warm-up", "DSA practice", "Interview reflection"]],
    assessment: ["Assessments", "Understand your starting point and choose a useful focus.", "Recent assessments", ["Diagnostic aptitude", "Skill snapshot", "Interview readiness"]],
    quiz: ["Practice", "Choose a gentle challenge and build confidence.", "Popular practice", ["Quantitative aptitude", "Logical reasoning", "Verbal ability"]],
    coding: ["Coding practice", "Explore a visual coding challenge in this mock interface.", "Problem 1", ["Two Sum", "Longest Subarray", "Valid Parentheses"]],
    coach: ["AI coach", "A learning companion for explanations and interview practice.", "Suggested prompts", ["Explain my weak topic", "Start interview practice", "Plan my next session"]],
    progress: ["Progress", "See what is developing, at a comfortable pace.", "Learning areas", ["Arrays", "DBMS", "Communication"]],
    profile: ["Profile", "Keep your learning preferences up to date.", "Profile details", ["Alex Learner", "Engineering student", "Placement preparation"]],
    settings: ["Settings", "Adjust language, privacy and learning preferences.", "Preferences", ["English / Kannada", "Session reminders", "Privacy controls"]],
  };
  const [title, subtitle, sectionTitle, items] = content[page] || ["Learning workspace", "Explore this mock learning screen.", "Available", ["Overview"]];
  return (
    <div className="generic-platform">
      <div className="platform-welcome"><div><p>LEARNING WORKSPACE</p><h1>{title}</h1></div></div>
      <p className="generic-subtitle">{subtitle}</p>
      {page === "coding" ? <CodingMock /> : page === "coach" ? <CoachMock /> : <div className="generic-list"><h2>{sectionTitle}</h2>{items.map((item, index) => <div className="generic-list-row" key={item}><span>0{index + 1}</span><strong>{item}</strong></div>)}</div>}
    </div>
  );
}

function CodingMock() {
  const [hintVisible, setHintVisible] = useState(false);
  return (
    <div className="coding-workspace">
      <div className="coding-description"><div className="coding-status"><span>MEDIUM</span><em>Sample problem</em></div><h2>Two Sum</h2><p>Given an array of numbers and a target, return indices of two values that add up to the target.</p><div className="example-card"><span>Example</span><code>numbers = [2, 7, 11, 15]<br />target = 9</code></div><button aria-expanded={hintVisible} onClick={() => setHintVisible((visible) => !visible)}><Lightbulb size={14} /> {hintVisible ? "Hide hint" : "Show hint"}</button>{hintVisible && <p className="coding-hint">Look for the complement of each number.</p>}</div>
      <div className="code-editor"><div className="code-toolbar"><span>solution.js · read-only preview</span></div><pre><code>{`function twoSum(numbers, target) {\n  // Add your approach here\n\n}`}</code></pre><div className="code-actions"><span>Code execution and submission are unavailable in this demo.</span><button type="button" disabled title="Code execution requires a backend service">Run sample</button><button type="button" disabled title="Code submission requires a backend service">Submit</button></div></div>
    </div>
  );
}

function CoachMock() {
  const [messages, setMessages] = useState([{ role: "coach", text: "Hi Alex — what would you like to work through today?" }]);
  const [draft, setDraft] = useState("");
  const send = (text) => {
    if (!text.trim()) return;
    setMessages((current) => [...current, { role: "learner", text }, { role: "coach", text: "A useful next step is to break it into a small example, explain your reasoning, then try the same idea in a different context." }]);
    setDraft("");
  };
  return (
    <div className="coach-workspace">
      <p className="coach-demo-note">Simulated demo responses — this chat is not connected to an AI service.</p>
      <div className="coach-dialog" aria-live="polite">{messages.map((message, index) => <div className={`coach-message ${message.role}`} key={index}><span>{message.role === "coach" ? "Simulated AI coach" : "You"}</span><p>{message.text}</p></div>)}</div>
      <div className="coach-prompts">{["Practise an interview", "Explain arrays", "Plan 15 minutes"].map((prompt) => <button key={prompt} onClick={() => send(prompt)}>{prompt}</button>)}</div>
      <form className="coach-input" onSubmit={(event) => { event.preventDefault(); send(draft); }}><input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Ask about a topic..." /><button aria-label="Send message"><Send size={15} /></button></form>
    </div>
  );
}

function PlatformShell() {
  const location = useLocation();
  const section = location.pathname.split("/").pop() || "dashboard";
  const titleMap = Object.fromEntries(platformNav.map(([label, id]) => [id, label]));
  return (
    <main className="platform-shell">
      <aside className="platform-sidebar">
        <a className="platform-wordmark" href="/"><span>vidhwan.</span><small>LEARNING</small></a>
        <nav aria-label="Learner navigation">
          {platformNav.map(([label, id, Icon]) => <NavLink key={id} to={`/platform/${id}`} aria-label={label} title={label} className={({ isActive }) => isActive ? "platform-nav-active" : ""}><Icon size={17} /><span>{label}</span></NavLink>)}
        </nav>
        <a className="platform-back" href="/"><ArrowLeftIcon /> Corporate website</a>
      </aside>
      <section className="platform-main">
        <header className="platform-header"><span>My learning / <strong>{titleMap[section] || "Workspace"}</strong></span><div><span className="platform-header-notice" aria-label="Notifications unavailable in this demo" title="Notifications are unavailable in this demo"><Bell size={16} /></span><span className="platform-user"><small>Alex · demo</small></span></div></header>
        <Routes>
          <Route path="dashboard" element={<PlatformDashboard />} />
          <Route path=":page" element={<PlatformRoute />} />
          <Route index element={<Navigate to="dashboard" replace />} />
        </Routes>
      </section>
    </main>
  );
}

function ArrowLeftIcon() {
  return <ArrowRight size={14} style={{ transform: "rotate(180deg)" }} />;
}

function PlatformRoute() {
  const { page } = useParams();
  return <GenericPlatformScreen page={page} />;
}

function RoleWorkspace({ role = "coach" }) {
  const location = useLocation();
  const isAdmin = role === "admin";
  const items = isAdmin
    ? [["Overview", "dashboard", LayoutDashboard], ["Tenants", "tenants", Building2], ["Learning packs", "packs", BookOpen], ["AI usage", "usage", Cpu], ["Budgets", "budgets", ChartNoAxesColumn], ["Audit", "audit", ShieldCheck]]
    : [["Overview", "dashboard", LayoutDashboard], ["Cohorts", "cohorts", Users], ["Learner progress", "learners", ChartNoAxesColumn], ["Topic mastery", "topics", Target], ["Needs support", "support", CircleHelp], ["Export", "export", Download]];
  const section = location.pathname.split("/").pop();
  const current = items.find(([, id]) => id === section)?.[0] || "Overview";
  const metrics = isAdmin
    ? [["Active tenants", "12"], ["Pack usage", "68%"], ["AI requests", "24.8k"], ["Monthly budget", "72%"]]
    : [["Active learners", "148"], ["Average mastery", "74%"], ["Activities today", "36"], ["Needs support", "9"]];
  return (
    <main className="platform-shell role-shell">
      <aside className="platform-sidebar">
        <a className="platform-wordmark" href="/"><span>vidhwan.</span><small>{isAdmin ? "ADMIN" : "COACH"}</small></a>
        <nav aria-label={`${role} navigation`}>{items.map(([label, id, Icon]) => <NavLink key={id} to={`/${role}/${id}`} aria-label={label} title={label} className={({ isActive }) => isActive ? "platform-nav-active" : ""}><Icon size={17} /><span>{label}</span></NavLink>)}</nav>
        <a className="platform-back" href="/"><ArrowLeftIcon /> Corporate website</a>
      </aside>
      <section className="platform-main">
        <header className="platform-header"><span>{isAdmin ? "Platform admin" : "Coach workspace"} / <strong>{current}</strong></span><div><span className="platform-header-notice" aria-label="Notifications unavailable in this demo" title="Notifications are unavailable in this demo"><Bell size={16} /></span><span className="platform-user"><small>{isAdmin ? "Admin · demo" : "Coach · demo"}</small></span></div></header>
        <div className="generic-platform role-dashboard">
          <div className="platform-welcome"><div><p>SAMPLE WORKSPACE DATA</p><h1>{isAdmin ? "Platform overview" : "Good morning, Coach."}</h1></div>{isAdmin ? null : <button className="platform-primary" type="button" disabled title="Report export is not connected in this demo"><Download size={14} /> Report export unavailable</button>}</div>
          <div className="role-metrics">{metrics.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
          <div className="role-content-grid">
            <section className="platform-card role-chart"><div className="platform-card-heading"><div><span>{isAdmin ? "USAGE" : "COHORT"}</span><h2>{isAdmin ? "AI usage by tenant" : "Learner progress"}</h2></div></div><div className="role-bars">{[68,82,54,74,61,88].map((value, index) => <div key={index}><i style={{ height: `${value}%` }} /><span>{index + 1}</span></div>)}</div></section>
            <section className="platform-card role-list"><div className="platform-card-heading"><div><span>{isAdmin ? "STATUS" : "FOLLOW-UP"}</span><h2>{isAdmin ? "Tenant health" : "Learners needing support"}</h2></div></div>{(isAdmin ? ["North Campus", "Career Academy", "Tech Institute"] : ["Maya S.", "Kiran R.", "Leena P."]).map((name, index) => <div className="role-row" key={name}><span>{index + 1}</span><strong>{name}</strong><em>{isAdmin ? ["Healthy", "Review", "Healthy"][index] : ["DBMS", "Communication", "Arrays"][index]}</em></div>)}</section>
          </div>
        </div>
      </section>
    </main>
  );
}

function App() {
  const location = useLocation();
  const isPlatform = location.pathname.startsWith("/platform/") || location.pathname.startsWith("/app/");
  const isWorkspace = isPlatform || location.pathname.startsWith("/coach/") || location.pathname.startsWith("/admin/");
  const isAuth = ["/login", "/signup", "/forgot-password", "/reset-password"].some((p) => location.pathname === p || location.pathname.startsWith(p + "/")) || location.pathname.startsWith("/invite/") || location.pathname.startsWith("/auth/");
  useEffect(() => {
    const hash = window.location.hash;
    if (hash) requestAnimationFrame(() => document.querySelector(hash)?.scrollIntoView());
  }, [location.pathname]);
  return (
    <>
      <CustomCursor />
      {isAuth ? null : isWorkspace ? null : <Navigation />}
      <Routes>
        <Route path="/" element={<><main><Hero /><Philosophy /><Pillars /><Labs /><Coaching /><Learning /><HRConsulting /><About /><Insights /><Contact /></main><Footer /></>} />
        <Route path="/about" element={<><AboutRoute /><Footer /></>} />
        <Route path="/labs" element={<><LabsRoute /><Footer /></>} />
        <Route path="/labs/products" element={<><LabsRoute /><Footer /></>} />
        <Route path="/labs/products/:slug" element={<><LabsRoute /><Footer /></>} />
        <Route path="/labs/projects" element={<><LabsRoute /><Footer /></>} />
        <Route path="/labs/institutions" element={<><LabsRoute /><Footer /></>} />
        <Route path="/learning" element={<><LearningRoute /><Footer /></>} />
        <Route path="/hr-consulting" element={<><HRRoute /><Footer /></>} />
        <Route path="/hr" element={<Navigate to="/hr-consulting" replace />} />
        <Route path="/insights" element={<><CorporatePage kicker="THE THINKING ROOM" title="Ideas to take with you."><Insights /></CorporatePage><Footer /></>} />
        <Route path="/insights/:slug" element={<><InsightArticleRoute /><Footer /></>} />
        <Route path="/contact" element={<><CorporatePage kicker="START A CONVERSATION" title="Have an idea? Let’s make it happen."><Contact /></CorporatePage><Footer /></>} />
        <Route path="/privacy" element={<><LegalRoute /><Footer /></>} />
        <Route path="/terms" element={<><LegalRoute terms /><Footer /></>} />
        <Route path="/legal/privacy" element={<><LegalRoute /><Footer /></>} />
        <Route path="/legal/terms" element={<><LegalRoute terms /><Footer /></>} />

        <Route path="/login" element={<PlatformAuth mode="login" />} />
        <Route path="/signup" element={<PlatformAuth mode="signup" />} />
        <Route path="/forgot-password" element={<PlatformAuth mode="forgot" />} />
        <Route path="/reset-password" element={<PlatformAuth mode="reset" />} />
        <Route path="/invite/:token" element={<PlatformAuth mode="invite" />} />

        <Route path="/auth/login" element={<Navigate to="/login" replace />} />
        <Route path="/auth/signup" element={<Navigate to="/signup" replace />} />
        <Route path="/auth/forgot" element={<Navigate to="/forgot-password" replace />} />
        <Route path="/auth/reset" element={<Navigate to="/reset-password" replace />} />
        <Route path="/auth/invite" element={<Navigate to="/invite/mock" replace />} />
        <Route path="/auth/*" element={<Navigate to="/login" replace />} />

        <Route path="/platform/*" element={<Navigate to="/app" replace />} />
        <Route path="/app/*" element={<PlatformShell />} />
        <Route path="/coach/*" element={<Navigate to="/app/coach" replace />} />
        <Route path="/admin/*" element={<Navigate to="/app/admin" replace />} />
        <Route path="/app/coach" element={<RoleWorkspace role="coach" />} />
        <Route path="/app/coach/*" element={<RoleWorkspace role="coach" />} />
        <Route path="/app/admin" element={<RoleWorkspace role="admin" />} />
        <Route path="/app/admin/tenants" element={<RoleWorkspace role="admin" />} />
        <Route path="/app/admin/packs" element={<RoleWorkspace role="admin" />} />
        <Route path="/app/admin/usage" element={<RoleWorkspace role="admin" />} />
        <Route path="/app/admin/audit" element={<RoleWorkspace role="admin" />} />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}

export default App;
