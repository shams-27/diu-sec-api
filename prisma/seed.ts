import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { PrismaClient, Wing } from "@prisma/client";
import { PDF_SAFE_TEXT_REGEX, RESOURCE_TYPES, SPONSOR_KINDS } from "@diu-sec/contracts";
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

/** shortcut: flat SVG placeholders keep demo images local; real photos can replace them later. */
async function savePlaceholder(name: string): Promise<string> {
  const file = `seed-${name}.svg`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#1d4ed8"/><text x="320" y="195" text-anchor="middle" font-family="sans-serif" font-size="32" fill="#ffffff">${name}</text></svg>`;
  await saveGeneratedFile(Buffer.from(svg), file);
  return `/uploads/${file}`;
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

  const resourceDemo: Record<(typeof RESOURCE_TYPES)[number], { title: string; url: string; tags: string[] }> = {
    CP_SHEET: { title: "DIU SEC competitive programming sheet", url: "https://github.com/diu-sec/cp-sheet", tags: ["CP", "problems"] },
    ROADMAP: { title: "Software engineering fresher roadmap", url: "https://github.com/diu-sec/roadmap", tags: ["freshers", "roadmap"] },
    GITHUB_REPO: { title: "Club open-source projects", url: "https://github.com/diu-sec", tags: ["open source", "GitHub"] },
    INTERVIEW_GUIDE: { title: "Internship interview guide", url: "https://github.com/diu-sec/interview-guide", tags: ["internship", "interview"] },
  };
  for (const [i, type] of RESOURCE_TYPES.entries()) {
    const item = resourceDemo[type];
    await prisma.resource.upsert({
      where: { id: `demo-resource-${i + 1}` },
      create: { id: `demo-resource-${i + 1}`, type, title: item.title, url: item.url, tags: item.tags },
      update: {},
    });
  }

  const sponsorDemo: Record<
    (typeof SPONSOR_KINDS)[number],
    { name: string; logo: string; websiteUrl: string; tier: string; bio: string }
  > = {
    PARTNER: {
      name: "DIU Career Center",
      logo: "partner",
      websiteUrl: "https://www.diu.edu.bd/",
      tier: "Industry partner",
      bio: "Career guidance and internship opportunities for DIU students.",
    },
    SPONSOR: {
      name: "SEC Alumni Network",
      logo: "sponsor",
      websiteUrl: "https://www.diu.edu.bd/",
      tier: "Alumni sponsor",
      bio: "Alumni mentors supporting club events and projects.",
    },
    FACULTY_ADVISOR: {
      name: "Department of Software Engineering",
      logo: "faculty",
      websiteUrl: "https://www.diu.edu.bd/",
      tier: "Faculty advisor",
      bio: "Faculty advisors from the Department of Software Engineering.",
    },
  };
  for (const [i, kind] of SPONSOR_KINDS.entries()) {
    const item = sponsorDemo[kind];
    await prisma.sponsor.upsert({
      where: { id: `demo-sponsor-${i + 1}` },
      create: {
        id: `demo-sponsor-${i + 1}`,
        kind,
        name: item.name,
        logoUrl: await savePlaceholder(item.logo),
        websiteUrl: item.websiteUrl,
        tier: item.tier,
        bio: item.bio,
        order: i,
      },
      update: {},
    });
  }

  const albumDemo = [
    {
      id: "demo-album-orientation",
      title: "Orientation 2026",
      category: "ORIENTATION" as const,
      logo: "orientation",
      photos: [
        { id: "demo-photo-orientation-1", caption: "Welcome session" },
        { id: "demo-photo-orientation-2", caption: "Club booth" },
      ],
    },
    {
      id: "demo-album-tech-fest",
      title: "Tech Fest 2026",
      category: "TECH_FEST" as const,
      logo: "tech-fest",
      photos: [
        { id: "demo-photo-tech-fest-1", caption: "Project showcase" },
        { id: "demo-photo-tech-fest-2", caption: "Award ceremony" },
      ],
    },
  ];
  for (const album of albumDemo) {
    await prisma.galleryAlbum.upsert({
      where: { id: album.id },
      create: { id: album.id, title: album.title, category: album.category, coverUrl: await savePlaceholder(album.logo) },
      update: {},
    });
    for (const [i, photo] of album.photos.entries()) {
      await prisma.galleryPhoto.upsert({
        where: { id: photo.id },
        create: {
          id: photo.id,
          albumId: album.id,
          url: await savePlaceholder(photo.id),
          caption: photo.caption,
          order: i,
        },
        update: {},
      });
    }
  }

  for (const [i, faq] of [
    {
      id: "demo-faq-eligibility",
      question: "Who can join DIU SEC?",
      answer: "Any DIU student with a valid departmental student ID can apply at /join.",
    },
    {
      id: "demo-faq-lab",
      question: "Where are the club labs?",
      answer: "Club sessions run in the Department of Software Engineering labs on campus.",
    },
    {
      id: "demo-faq-events",
      question: "Do I need to be a member to join events?",
      answer: "Anyone can reserve a seat; members get early access to workshops and contests.",
    },
    {
      id: "demo-faq-card",
      question: "When is my digital member ID card active?",
      answer: "It is marked pending until an admin approves your application, then it becomes active.",
    },
    {
      id: "demo-faq-contact",
      question: "How can I contact the club?",
      answer: "Use the form at /contact for membership, event or general questions.",
    },
  ].entries()) {
    await prisma.faq.upsert({
      where: { id: faq.id },
      create: { id: faq.id, question: faq.question, answer: faq.answer, order: i },
      update: {},
    });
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
