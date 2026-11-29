import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { PrismaClient, Wing } from "@prisma/client";
import { PDF_SAFE_TEXT_REGEX } from "@diu-sec/contracts";
import { PDFDocument, StandardFonts } from "pdf-lib";
import QRCode from "qrcode";
import { prisma } from "../src/shared/db.js";

const WINGS = [
  {
    slug: "competitive-programming",
    name: "Competitive Programming",
    description: "Problem solving, contests and the DIU SEC CP track.",
    responsibilities: ["Weekly problem sessions", "ICPC/NCPC preparation", "Intra-university contests"],
  },
  {
    slug: "web-mobile-dev",
    name: "Web & Mobile Development",
    description: "Modern web and mobile product building.",
    responsibilities: ["Web workshops", "Mobile app projects", "Code reviews"],
  },
  {
    slug: "ai-ml",
    name: "AI/ML",
    description: "Applied machine learning and data projects.",
    responsibilities: ["ML study group", "Project mentoring", "Research talks"],
  },
  {
    slug: "cyber-security-devops",
    name: "Cyber Security & DevOps",
    description: "Security fundamentals and reliable infrastructure.",
    responsibilities: ["CTF practices", "CI/CD workshops", "Cloud labs"],
  },
  {
    slug: "ui-ux",
    name: "UI/UX",
    description: "Human-centred design for club products.",
    responsibilities: ["Design critiques", "Prototyping sessions", "Usability testing"],
  },
] as const;

const SEEDED_CERT_ID = "DIU-SEC-CERT-A1B2C3";

/** cuid-shaped IDs keep seeded committee rows editable by the admin validators. */
const demoCommitteeId = (label: string) => `c${label.toLowerCase().replace(/[^a-z0-9]/g, "").padEnd(24, "0").slice(0, 24)}`;

/** shortcut: unsupported seed placeholder glyphs become ?, embedded Unicode fonts are out of scope. */
function pdfSafe(value: string): string {
  return Array.from(value, (char) => (PDF_SAFE_TEXT_REGEX.test(char) ? char : "?")).join("");
}

/** Landscape certificate with a QR pointing at the public verify page. */
async function renderCertificatePdf(
  certId: string,
  recipientName: string,
  eventTitle: string,
  siteUrl: string,
  issuedAt: Date,
): Promise<Uint8Array> {
  const verifyUrl = `${siteUrl.replace(/\/+$/, "")}/verify/${certId}`;
  const dataUrl = await QRCode.toDataURL(verifyUrl, { margin: 1, width: 256 });
  const qrPng = Buffer.from(dataUrl.split(",")[1] ?? "", "base64");

  const pdf = await PDFDocument.create();
  const page = pdf.addPage([842, 595]);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);

  page.drawText("DIU SOFTWARE ENGINEERING CLUB", { x: 60, y: 520, size: 12, font: bold });
  page.drawText("CERTIFICATE OF ACHIEVEMENT", { x: 60, y: 460, size: 30, font: bold });
  page.drawText(pdfSafe(`This is proudly presented to ${recipientName}`), { x: 60, y: 400, size: 18, font: bold });
  page.drawText(pdfSafe(`for participant contribution - ${eventTitle}`), { x: 60, y: 370, size: 14, font: regular });
  page.drawText(`Certificate ID: ${certId}`, { x: 60, y: 180, size: 12, font: bold });
  page.drawText(`Issued ${issuedAt.toISOString().slice(0, 10)}`, { x: 60, y: 158, size: 11, font: regular });

  const qr = await pdf.embedPng(qrPng);
  page.drawImage(qr, { x: 675, y: 70, width: 108, height: 108 });

  return pdf.save();
}

async function saveGeneratedFile(bytes: Uint8Array, name: string): Promise<string> {
  const dir = path.join(process.cwd(), "uploads");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), bytes);
  return `/uploads/${name}`;
}

/** Local SVG placeholders mirror the reference bytes; EEXIST keeps reruns non-destructive. */
async function seedImage(name: string, label: string): Promise<string> {
  const dir = path.join(process.cwd(), "uploads");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" role="img" aria-label="${label}"><rect width="800" height="600" fill="#0f172a"/><text x="400" y="310" fill="#e2e8f0" font-family="sans-serif" font-size="40" text-anchor="middle">${label}</text></svg>`;
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), svg, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  return `/uploads/${name}`;
}

export async function runSeed(
  prisma: PrismaClient,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  void fetchImpl; // reserved for injected network access; seed itself performs none
  const bootstrapOnly = env.BOOTSTRAP_ONLY === "true";
  const demo = env.SEED_DEMO === "true" && !bootstrapOnly;
  const siteUrl = env.PUBLIC_SITE_URL ?? "http://localhost:4000";
  const adminEmail = (env.SUPER_ADMIN_EMAIL || "president@diu.edu.bd").toLowerCase();

  await prisma.user.upsert({
    where: { email: adminEmail },
    create: { email: adminEmail, name: "DIU SEC President", role: "SUPER_ADMIN" },
    update: demo ? { role: "SUPER_ADMIN" } : {},
  });

  const wings: Record<string, Wing> = {};
  for (const wing of WINGS) {
    const row = await prisma.wing.upsert({
      where: { slug: wing.slug },
      create: { ...wing, responsibilities: [...wing.responsibilities] },
      update: demo
        ? { name: wing.name, description: wing.description, responsibilities: [...wing.responsibilities] }
        : {},
    });
    wings[wing.slug] = row;
  }

  // Default seed: real admin account plus wing structure, no demo content.
  if (!demo) return;

  const current = await prisma.execSession.upsert({
    where: { year: 2026 },
    create: { year: 2026, label: "2026 Executive Committee", isCurrent: true },
    update: {},
  });
  const previous = await prisma.execSession.upsert({
    where: { year: 2025 },
    create: { year: 2025, label: "2025 Executive Committee", archived: true },
    update: {},
  });

  for (const [i, title] of ["President", "General Secretary"].entries()) {
    const id = demoCommitteeId(`${title}${current.year}${i}`);
    await prisma.committeeMember.upsert({
      where: { id },
      create: {
        id,
        sessionId: current.id,
        name: title === "President" ? "DIU SEC President" : "DIU SEC General Secretary",
        title,
        batch: "2022",
        order: i,
        socialLinks: { linkedin: "https://www.linkedin.com/" },
      },
      update: {},
    });
  }
  for (const [i, entry] of [
    { name: "Demo Vice President", title: "Vice President", batch: "2023" },
    { name: "Demo Technical Lead", title: "Technical Lead", batch: "2023" },
  ].entries()) {
    const id = demoCommitteeId(`${entry.title}${i}`);
    await prisma.committeeMember.upsert({
      where: { id },
      create: { id, sessionId: current.id, ...entry, order: i + 2 },
      update: {},
    });
  }

  const previousId = demoCommitteeId("formerpresident");
  await prisma.committeeMember.upsert({
    where: { id: previousId },
    create: {
      id: previousId,
      sessionId: previous.id,
      name: "Former President",
      title: "President",
      batch: "2021",
      order: 0,
    },
    update: {},
  });

  const memberEmail = "demo.member@diu.edu.bd";
  const member = await prisma.member.upsert({
    where: { email: memberEmail },
    create: {
      studentId: "221-35-100",
      name: "Demo Member",
      email: memberEmail,
      batch: "2022",
      wingPrefId: wings["competitive-programming"].id,
      status: "APPROVED",
      memberCardNo: "SEC-2026-0001",
      cardIssuedAt: new Date("2026-01-15T00:00:00Z"),
    },
    update: { status: "APPROVED" },
  });
  await prisma.wingMember.upsert({
    where: { wingId_memberId: { wingId: wings["competitive-programming"].id, memberId: member.id } },
    create: { wingId: wings["competitive-programming"].id, memberId: member.id, role: "CORE" },
    update: {},
  });

  // Approved leads make public wing rosters and wing-scoped admin pages demoable.
  for (const [i, entry] of [
    { slug: "web-mobile-dev", email: "lead.web@diu.edu.bd", name: "Web Wing Lead", studentId: "222-35-201", role: "LEAD" as const },
    { slug: "ai-ml", email: "core.ai@diu.edu.bd", name: "AI Core Member", studentId: "222-35-202", role: "CORE" as const },
  ].entries()) {
    const lead = await prisma.member.upsert({
      where: { email: entry.email },
      create: {
        studentId: entry.studentId,
        name: entry.name,
        email: entry.email,
        batch: "2023",
        wingPrefId: wings[entry.slug].id,
        status: "APPROVED",
        memberCardNo: `SEC-2026-000${i + 2}`,
        cardIssuedAt: new Date("2026-01-15T00:00:00Z"),
      },
      update: { status: "APPROVED", wingPrefId: wings[entry.slug].id },
    });
    await prisma.wingMember.upsert({
      where: { wingId_memberId: { wingId: wings[entry.slug].id, memberId: lead.id } },
      create: { wingId: wings[entry.slug].id, memberId: lead.id, role: entry.role },
      update: { role: entry.role },
    });
  }
  await prisma.user.upsert({
    where: { email: "lead.web@diu.edu.bd" },
    create: { email: "lead.web@diu.edu.bd", name: "Web Wing Lead", role: "WING_LEAD", wingId: wings["web-mobile-dev"].id },
    update: { role: "WING_LEAD", wingId: wings["web-mobile-dev"].id },
  });

  // Pending applicants let A-02 review and wing-scoped reads be demoed without applying first.
  for (const applicant of [
    { studentId: "223-35-201", name: "Pending Applicant (Web)", email: "pending.web@diu.edu.bd", slug: "web-mobile-dev" },
    { studentId: "223-35-202", name: "Pending Applicant (AI)", email: "pending.ai@diu.edu.bd", slug: "ai-ml" },
  ]) {
    await prisma.member.upsert({
      where: { email: applicant.email },
      create: {
        studentId: applicant.studentId,
        name: applicant.name,
        email: applicant.email,
        status: "PENDING",
        wingPrefId: wings[applicant.slug].id,
      },
      update: { studentId: applicant.studentId, name: applicant.name, wingPrefId: wings[applicant.slug].id },
    });
  }

  const event = await prisma.event.upsert({
    where: { slug: "freshers-hackathon-2026" },
    create: {
      type: "HACKATHON",
      slug: "freshers-hackathon-2026",
      title: "DIU SEC Freshers Hackathon 2026",
      description: "A 24-hour beginner-friendly hackathon for new SWE students.",
      syllabus: { schedule: ["Day 1: kickoff", "Day 2: demo"] },
      startsAt: new Date("2026-12-15T09:00:00Z"),
      endsAt: new Date("2026-12-16T09:00:00Z"),
      capacity: 50,
      seatsTaken: 1,
      status: "PUBLISHED",
      wingId: wings["web-mobile-dev"].id,
    },
    update: { status: "PUBLISHED" },
  });
  await prisma.registration.upsert({
    where: { eventId_email: { eventId: event.id, email: memberEmail } },
    create: { eventId: event.id, memberId: member.id, name: member.name, email: memberEmail, qrToken: "seed-qr-token-0001" },
    update: {},
  });

  const pastEvent = await prisma.event.upsert({
    where: { slug: "web-workshop-2026" },
    create: {
      type: "WORKSHOP",
      slug: "web-workshop-2026",
      title: "Modern Web Workshop 2026",
      description: "A hands-on introduction to shipping accessible React applications.",
      syllabus: { schedule: ["Morning: components", "Afternoon: project"] },
      startsAt: new Date("2026-10-10T09:00:00Z"),
      endsAt: new Date("2026-10-10T16:00:00Z"),
      capacity: 20,
      seatsTaken: 2,
      status: "PUBLISHED",
      wingId: wings["web-mobile-dev"].id,
    },
    update: { status: "PUBLISHED", startsAt: new Date("2026-10-10T09:00:00Z") },
  });
  for (const [i, registration] of [
    { email: "lead.web@diu.edu.bd", name: "Web Wing Lead" },
    { email: "core.ai@diu.edu.bd", name: "AI Core Member" },
  ].entries()) {
    await prisma.registration.upsert({
      where: { eventId_email: { eventId: pastEvent.id, email: registration.email } },
      create: { eventId: pastEvent.id, name: registration.name, email: registration.email, qrToken: `seed-qr-past-${i + 1}` },
      update: {},
    });
  }

  const issuedAt = new Date("2026-11-20T00:00:00Z");
  const pdf = await renderCertificatePdf(SEEDED_CERT_ID, member.name, event.title, siteUrl, issuedAt);
  const pdfUrl = await saveGeneratedFile(pdf, `seed-${SEEDED_CERT_ID}.pdf`);
  await prisma.certificate.upsert({
    where: { certId: SEEDED_CERT_ID },
    create: {
      certId: SEEDED_CERT_ID,
      recipientName: member.name,
      recipientEmail: memberEmail,
      type: "PARTICIPANT",
      eventId: event.id,
      pdfUrl,
      issuedAt,
    },
    update: { pdfUrl },
  });

  await prisma.notice.upsert({
    where: { id: "seed-notice-recruitment" },
    create: {
      id: "seed-notice-recruitment",
      title: "DIU SEC recruitment is open",
      body: "Applications for the 2026 batch are now open at /join.",
      category: "RECRUITMENT",
      pinned: true,
      publishAt: new Date("2026-11-01T00:00:00Z"),
    },
    update: {},
  });

  for (const resource of [
    {
      id: "seed-resource-cp-sheet",
      type: "CP_SHEET" as const,
      title: "DIU SEC CP problem sheet",
      url: "https://github.com/diu-sec/cp-sheet",
      tags: ["cp", "beginner"],
    },
    {
      id: "seed-resource-roadmap",
      type: "ROADMAP" as const,
      title: "Freshers' software engineering roadmap",
      url: "https://github.com/diu-sec/roadmap",
      tags: ["freshers", "roadmap"],
    },
    {
      id: "seed-resource-github",
      type: "GITHUB_REPO" as const,
      title: "Club open-source repositories",
      url: "https://github.com/diu-sec",
      tags: ["open-source", "projects"],
    },
    {
      id: "seed-resource-interview",
      type: "INTERVIEW_GUIDE" as const,
      title: "Technical interview guide",
      url: "https://github.com/diu-sec/interview-guide",
      tags: ["interview", "career"],
    },
  ]) {
    await prisma.resource.upsert({ where: { id: resource.id }, create: resource, update: {} });
  }

  for (const sponsor of [
    {
      id: "seed-sponsor-partner",
      kind: "PARTNER" as const,
      name: "Daffodil Software",
      websiteUrl: "https://www.daffodilsoft.com/",
      tier: "Gold",
      bio: "Industry partner supporting club workshops and project mentoring.",
      order: 0,
    },
    {
      id: "seed-sponsor-sponsor",
      kind: "SPONSOR" as const,
      name: "DevTools Bangladesh",
      websiteUrl: "https://example.com/devtools",
      tier: "Silver",
      bio: "Sponsors contest prizes and community meetups.",
      order: 1,
    },
    {
      id: "seed-sponsor-advisor",
      kind: "FACULTY_ADVISOR" as const,
      name: "Dr. SWE Advisor",
      websiteUrl: "https://swe.diu.edu.bd/",
      tier: "Advisor",
      bio: "Faculty advisor from the Department of Software Engineering (code 35).",
      order: 2,
    },
  ]) {
    const logoUrl = await seedImage(`${sponsor.id}.svg`, sponsor.name);
    await prisma.sponsor.upsert({ where: { id: sponsor.id }, create: { ...sponsor, logoUrl }, update: {} });
  }

  for (const album of [
    {
      id: "seed-album-orientation",
      title: "Orientation 2026",
      category: "ORIENTATION" as const,
      photos: ["Welcome session", "Lab walkthrough"],
    },
    {
      id: "seed-album-contest",
      title: "Intra-university CP contest",
      category: "CONTEST" as const,
      photos: ["Opening round", "Awards ceremony"],
    },
    {
      id: "seed-album-techfest",
      title: "Tech fest builds",
      category: "TECH_FEST" as const,
      photos: ["Project demo", "Mentoring desk"],
    },
  ]) {
    const coverUrl = await seedImage(`${album.id}-cover.svg`, album.title);
    await prisma.galleryAlbum.upsert({
      where: { id: album.id },
      create: { id: album.id, title: album.title, category: album.category, coverUrl },
      update: {},
    });
    for (const [index, caption] of album.photos.entries()) {
      const id = `${album.id}-photo-${index}`;
      const url = await seedImage(`${id}.svg`, caption);
      await prisma.galleryPhoto.upsert({
        where: { id },
        create: { id, albumId: album.id, url, caption, order: index },
        update: {},
      });
    }
  }

  for (const [i, question] of [
    "Who can apply for DIU SEC membership?",
    "Where are the club labs located?",
  ].entries()) {
    await prisma.faq.upsert({
      where: { id: `seed-faq-${i}` },
      create: {
        id: `seed-faq-${i}`,
        question,
        answer:
          i === 0
            ? "Any DIU SWE student with a valid XXX-35-XXX ID and an institutional email."
            : "The SWE labs are on the DIU campus; check the latest notice for the room number.",
        order: i,
      },
      update: {},
    });
  }

  const magazineIssueId = "seed-magazine-issue-1";
  const magazinePdf = await PDFDocument.create();
  const magazinePage = magazinePdf.addPage([595, 842]);
  const magazineFont = await magazinePdf.embedFont(StandardFonts.HelveticaBold);
  magazinePage.drawText("DIU SEC Tech Review - Issue 1", { x: 48, y: 760, size: 24, font: magazineFont });
  magazinePage.drawText("Stories from the Software Engineering Club.", { x: 48, y: 720, size: 12, font: magazineFont });
  const magazinePdfUrl = await saveGeneratedFile(await magazinePdf.save(), `${magazineIssueId}.pdf`);
  await prisma.magazineIssue.upsert({
    where: { id: magazineIssueId },
    create: {
      id: magazineIssueId,
      number: 1,
      title: "DIU SEC Tech Review 2026",
      pdfUrl: magazinePdfUrl,
      featured: true,
      publishedAt: new Date("2026-10-15T00:00:00Z"),
    },
    update: {},
  });
  await prisma.article.upsert({
    where: { id: "seed-article-1" },
    create: {
      id: "seed-article-1",
      title: "How our CP track prepares for ICPC",
      body: "Weekly contests, problem reviews and peer mentoring make the CP track a reliable path into competitive programming.\n\nMembers start with fundamentals, then move to regional-level problem sets.",
      authorName: "Jane Doe",
      authorEmail: "jane@diu.edu.bd",
      status: "APPROVED",
      issueId: magazineIssueId,
    },
    update: {},
  });
  await prisma.article.upsert({
    where: { id: "seed-article-2" },
    create: {
      id: "seed-article-2",
      title: "Designing accessible club tools",
      body: "A short field guide to focus rings, semantic markup and readable contrast for student projects.",
      authorName: "John Roe",
      status: "SUBMITTED",
    },
    update: {},
  });

  for (const project of [
    {
      id: "seed-project-cp-tracker",
      title: "CP Tracker",
      description: "Track solved problems, contests and weekly progress for the competitive programming track.",
      githubUrl: "https://github.com/diu-sec/cp-tracker",
      demoUrl: "https://sec.example/cp-tracker",
      techStack: ["Next.js", "TypeScript"],
      contributors: ["Jane Doe", "John Roe"],
      tags: ["cp", "dashboard"],
      featured: true,
    },
    {
      id: "seed-project-campus-map",
      title: "DIU Campus Map",
      description: "An interactive guide to labs, halls and common spaces for new Software Engineering students.",
      githubUrl: "https://github.com/diu-sec/campus-map",
      techStack: ["React", "Tailwind"],
      contributors: ["John Roe"],
      tags: ["web", "freshers"],
      featured: false,
    },
  ]) {
    await prisma.project.upsert({
      where: { id: project.id },
      create: { ...project, status: "APPROVED" },
      update: {},
    });
  }

  for (const entry of [
    {
      id: "seed-hof-icpc",
      category: "ICPC" as const,
      title: "ICPC regional finalists",
      personName: "Jane Doe",
      year: 2026,
      description: "Qualified for the ICPC regional finals from DIU.",
      verified: true,
    },
    {
      id: "seed-hof-gsoc",
      category: "GSOC" as const,
      title: "Google Summer of Code contributor",
      personName: "John Roe",
      year: 2025,
      description: "Contributed to an open-source mentoring organisation.",
      verified: true,
    },
    {
      id: "seed-hof-alumni",
      category: "ALUMNI" as const,
      title: "Distinguished alumni spotlight",
      personName: "Ayesha Rahman",
      year: 2024,
      description: "Awaiting verification from the executive panel.",
      verified: false,
    },
  ]) {
    await prisma.hallOfFameEntry.upsert({ where: { id: entry.id }, create: entry, update: {} });
  }

  for (const notice of [
    {
      id: "seed-notice-contest",
      title: "Weekly CP contest opens",
      body: "Registration for this week's contest is open until Thursday evening.",
      category: "CONTEST" as const,
      pinned: false,
      publishAt: new Date("2026-11-25T00:00:00Z"),
    },
    {
      id: "seed-notice-expired",
      title: "Old committee meeting",
      body: "This notice is kept to demonstrate the expired-notice filter.",
      category: "COMMITTEE" as const,
      pinned: false,
      publishAt: new Date("2026-10-01T00:00:00Z"),
      expireAt: new Date("2026-11-01T00:00:00Z"),
    },
    {
      id: "seed-notice-scheduled",
      title: "Winter workshop schedule",
      body: "The winter workshop schedule will be published next month.",
      category: "CAMPUS" as const,
      pinned: false,
      publishAt: new Date("2026-12-01T00:00:00Z"),
    },
  ]) {
    await prisma.notice.upsert({ where: { id: notice.id }, create: notice, update: {} });
  }
}

const invokedDirectly =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  runSeed(prisma, process.env)
    .then(() => console.log(process.env.SEED_DEMO === "true" && process.env.BOOTSTRAP_ONLY !== "true" ? "Seed complete" : "Bootstrap complete"))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
