import type { z } from "zod";
import type { certIssueSchema, contactSchema, memberApplicationSchema } from "./validators.js";

export type MemberApplicationDto = z.infer<typeof memberApplicationSchema>;
export type ContactDto = z.infer<typeof contactSchema>;
export type CertificateIssueDto = z.infer<typeof certIssueSchema>;

/** Public membership projection; never exposes email/phone. */
export interface MemberPublicDto {
  id: string;
  name: string;
  studentId: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "REVOKED";
  memberCardNo: string | null;
  wingPrefId: string | null;
}

/** Public card detail; adds only the contact fields the reference ID card renders. */
export interface MemberCardDto extends MemberPublicDto {
  email: string;
  batch: string | null;
  wingName: string | null;
}

/** Wing picker option. */
export interface WingOptionDto {
  id: string;
  slug: string;
  name: string;
}

/** Public home event card; dates are ISO strings. */
export interface HomeEventDto {
  id: string;
  slug: string;
  title: string;
  type: "HACKATHON" | "WORKSHOP" | "COURSE";
  startsAt: string;
  capacity: number;
  seatsTaken: number;
}

/** Public wing card on the home page. */
export interface HomeWingDto {
  id: string;
  slug: string;
  name: string;
  description: string;
}

/** Public home highlights payload. */
export interface HomeHighlightsDto {
  upcoming: HomeEventDto[];
  wings: HomeWingDto[];
  nextEvent: HomeEventDto | null;
  nowIso: string;
}

/** A-01 dashboard stat card. */
export interface DashboardCardDto {
  label: string;
  value: number;
}

/** A-01 wing-wise member distribution entry; wings with no approved members are zero-valued. */
export interface DashboardChartEntryDto {
  name: string;
  members: number;
}

/** A-01 dashboard payload. */
export interface DashboardDto {
  cards: DashboardCardDto[];
  chart: DashboardChartEntryDto[];
}

/** A-12 audit row; JSON snapshots stay opaque and every date is an ISO string. */
export interface AuditLogDto {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  action: "CREATE" | "UPDATE" | "DELETE" | "APPROVE" | "REJECT" | "REVOKE" | "REISSUE" | "PUBLISH" | "LOGIN" | "EXPORT";
  entity: string;
  entityId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
}

type CertTypeValue = "PARTICIPANT" | "WINNER" | "EXECUTIVE" | "COURSE";

/** A-03 executive session; dates stay out because the UI only needs the year. */
export interface SessionDto {
  id: string;
  year: number;
  label: string;
  isCurrent: boolean;
  archived: boolean;
}

/** A-03 committee card; JSON social links are normalised to a string map. */
export interface CommitteeMemberDto {
  id: string;
  sessionId: string;
  name: string;
  title: string;
  batch: string | null;
  photoUrl: string | null;
  socialLinks: Record<string, string>;
  order: number;
}

/** Public committee payload: flat rows so the web page can filter by sessionId. */
export interface CommitteeDto {
  sessions: SessionDto[];
  members: CommitteeMemberDto[];
}

/** A-04 wing roster member. */
export interface RosterDto {
  id: string;
  memberId: string;
  name: string;
  batch: string | null;
  status: "APPROVED" | "PENDING" | "REJECTED" | "REVOKED";
  role: "LEAD" | "CORE" | "MEMBER";
}

/** A-04 wing detail; all dates in API DTOs are ISO strings, never Prisma values. */
export interface WingDetailDto {
  id: string;
  slug: string;
  name: string;
  description: string;
  responsibilities: string[];
  syllabusUrl: string | null;
  roster: RosterDto[];
}

/** Approved member available for a wing lead or roster assignment. */
export interface EligibleMemberDto {
  id: string;
  name: string;
  batch: string | null;
}

/** Public wings list payload. */
export interface WingsPageDto {
  wings: WingDetailDto[];
  members: EligibleMemberDto[];
}

/** A-05 event; `seatsTaken` drives the live seat counter. */
export interface EventDto {
  id: string;
  type: "HACKATHON" | "WORKSHOP" | "COURSE";
  slug: string;
  title: string;
  description: string;
  syllabus: Record<string, unknown> | null;
  startsAt: string;
  endsAt: string | null;
  capacity: number;
  seatsTaken: number;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  wingId: string | null;
  wingName: string | null;
}

/** Public events payload; tab filtering happens in the web page. */
export interface EventsPageDto {
  events: EventDto[];
}

/** A-05 registration; the QR token also serves as the manual check-in code. */
export interface RegistrationDto {
  id: string;
  eventId: string;
  name: string;
  email: string;
  status: "CONFIRMED" | "CANCELLED" | "WAITLIST";
  qrToken: string;
  checkedInAt: string | null;
  createdAt: string;
}

/** Public registration response with a ready-to-render QR image. */
export interface RegistrationResultDto {
  registration: RegistrationDto;
  qrDataUrl: string;
}

/** Module 09 lookup result; no certificate is returned for NOT_FOUND. */
export interface VerifyDto {
  status: "VALID" | "REVOKED" | "NOT_FOUND";
  certificate?: {
    certId: string;
    recipientName: string;
    type: CertTypeValue;
    eventTitle: string | null;
    issuedAt: string;
    pdfUrl: string | null;
    revokedAt: string | null;
    revokeReason: string | null;
  };
}

/** A-06 certificate row for the admin table and revoke action. */
export interface CertificateAdminDto {
  id: string;
  certId: string;
  recipientName: string;
  recipientEmail: string | null;
  type: CertTypeValue;
  eventId: string | null;
  eventTitle: string | null;
  status: "VALID" | "REVOKED";
  pdfUrl: string | null;
  issuedAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
}

/** Public magazine issue summary. */
export interface MagazineIssueDto {
  id: string;
  number: number;
  title: string;
  pdfUrl: string | null;
  coverUrl: string | null;
  featured: boolean;
  publishedAt: string | null;
}

/** Public magazine article. */
export interface MagazineArticleDto {
  id: string;
  issueId: string | null;
  title: string;
  body: string;
  authorName: string | null;
  status: "SUBMITTED" | "APPROVED" | "REJECTED";
  createdAt: string;
}

/** Public magazine issue detail with its approved articles. */
export interface MagazineIssueDetailDto extends MagazineIssueDto {
  articles: MagazineArticleDto[];
}

/** Admin magazine issue row with article counts/metadata. */
export interface MagazineAdminIssueDto extends MagazineIssueDto {
  articleCount: number;
}

/** Admin magazine payload. */
export interface MagazineAdminDto {
  issues: MagazineAdminIssueDto[];
  articles: MagazineArticleDto[];
}

/** Public/admin project row. */
export interface ProjectDto {
  id: string;
  title: string;
  description: string;
  githubUrl: string;
  demoUrl: string | null;
  techStack: string[];
  contributors: string[];
  tags: string[];
  status: "SUBMITTED" | "APPROVED" | "REJECTED";
  featured: boolean;
  createdAt: string;
}

/** Hall of fame entry. */
export interface HallOfFameEntryDto {
  id: string;
  category: "ICPC" | "NCPC" | "HACKATHON" | "GSOC" | "ALUMNI";
  title: string;
  personName: string;
  year: number;
  description: string;
  imageUrl: string | null;
  verified: boolean;
  createdAt: string;
}

/** Public notice. */
export interface NoticeDto {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  publishAt: string | null;
  expireAt: string | null;
  category: "RECRUITMENT" | "COMMITTEE" | "CONTEST" | "CAMPUS" | "URGENT";
  createdAt: string;
}

/** Admin notice payload; `nowIso` comes from the server clock so scheduled states match status rendering. */
export interface NoticeAdminDto {
  notices: NoticeDto[];
  nowIso: string;
}

export interface ResourceDto {
  id: string;
  type: "CP_SHEET" | "ROADMAP" | "GITHUB_REPO" | "INTERVIEW_GUIDE";
  title: string;
  url: string;
  tags: string[];
  createdAt: string;
}

export interface ResourcePageDto {
  resources: ResourceDto[];
}

export interface SponsorDto {
  id: string;
  kind: "PARTNER" | "SPONSOR" | "FACULTY_ADVISOR";
  name: string;
  logoUrl: string | null;
  websiteUrl: string | null;
  tier: string | null;
  bio: string | null;
  order: number;
  createdAt: string;
}

export interface SponsorPageDto {
  sponsors: SponsorDto[];
}

export interface GalleryPhotoDto {
  id: string;
  albumId: string;
  url: string;
  caption: string | null;
  order: number;
}

export interface GalleryAlbumDto {
  id: string;
  title: string;
  category: "ORIENTATION" | "CONTEST" | "TECH_FEST" | "OTHER";
  coverUrl: string | null;
  photos: GalleryPhotoDto[];
  createdAt: string;
}

export interface GalleryPageDto {
  albums: GalleryAlbumDto[];
}

export interface FaqDto {
  id: string;
  question: string;
  answer: string;
  order: number;
}

export interface FaqPageDto {
  faqs: FaqDto[];
}

/** A-12 access row; no timestamps or raw Prisma row leaves the API. */
export interface AccessUserDto {
  id: string;
  email: string;
  name: string | null;
  role: "SUPER_ADMIN" | "GENERAL_SECRETARY" | "WING_LEAD" | "PUBLICATION_EDITOR" | null;
  wingId: string | null;
  wingName: string | null;
}

export interface AccessPageDto {
  users: AccessUserDto[];
}

export interface AuditPageDto {
  rows: AuditLogDto[];
}
