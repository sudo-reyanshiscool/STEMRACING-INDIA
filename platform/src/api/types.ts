import type {TeamAccount,AccountImportRow,AccountImportResult} from './team-accounts';
import type {TeamBrandingProfile,BrandingAssetFile} from './team-branding';
import type {TeamDriver,EventDriverRow,DriverPortrait} from './team-drivers';
import type {CompetitionLevel,EventBranding,NewEvent} from './event-branding';
import type {NamedEventInput,EventNameInput,BatchRole,BatchOutcome} from './event-naming';
import type {ScheduleDoc,ScheduleState,TeamSchedule} from '../scheduling';
import type {SubmissionState,SubmissionRule} from './submissions';
import type {TeamFile,TeamFileInput} from './team-files';
import type { RacingSetup, RacingSetupInput } from '../racing/competition';
import type { TeamContact, ResultMailState, ResultsPacket, ResultMailSelection } from './result-mail';
import type {DrawLotsState,TeamNumberAssignment,JudgeLotAssignment} from './draw-lots';
import type { RaceHeat, RaceInput, TimingState, TimingPair } from '../racing';
import type { PanelId, RankRow, Ruleset } from '../engine';
import type { CardReview, FeedbackRow, NominationRow } from './review';
import type { TeamCompulsoryAssets, TeamColours, TeamMemberPortrait, CompulsoryAssetKey, StoredCompulsoryFile } from './compulsory-assets';

export type PhotoProcessingStatus = 'pending' | 'processing' | 'completed' | 'failed';
export type PhotoApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface TeamPhoto {
  id: string;
  eventId: string;
  teamId: string;
  revision: number;
  version: number;
  originalName: string;
  originalMime: string;
  originalSize: number;
  originalWidth: number | null;
  originalHeight: number | null;
  originalPath: string;
  processedPath: string | null;
  processedSize: number | null;
  processedWidth: number | null;
  processedHeight: number | null;
  approvedPath: string | null;
  approvedSize: number | null;
  approvedWidth: number | null;
  approvedHeight: number | null;
  processingStatus: PhotoProcessingStatus;
  approvalStatus: PhotoApprovalStatus;
  processingError: string | null;
  retryCount: number;
  mediaConsent: boolean;
  uploadedAt: string;
  processedAt: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  correctionNotes: string | null;
  hasOriginal: boolean;
  hasProcessed: boolean;
  hasApproved: boolean;
}

export interface TeamPhotoUploadInput {
  name: string;
  mime: string;
  base64: string;
  mediaConsent: boolean;
  width?: number;
  height?: number;
}

export interface TeamPhotoHistoryItem {
  id: string;
  eventId: string;
  teamId: string;
  version: number;
  approvedPath: string;
  approvedSize: number;
  approvedWidth: number | null;
  approvedHeight: number | null;
  approvedAt: string;
  approvedBy: string | null;
  correctionNotes: string | null;
}

export interface BroadcastPhoto {
  teamId: string;
  teamNumber: string;
  teamName: string;
  school: string;
  isApprovedPhoto: boolean;
  photoBase64: string | null;
  photoWidth: number | null;
  photoHeight: number | null;
  logoBase64: string | null;
  logoMime: string | null;
}

export type OrganiserScope = 'competition' | 'platform' | 'spectator';
export interface PlatformAccess {
  viewerId?: string | null; ownerId?: string; canAdminister?: boolean; displayTitle?: string | null;
  kind: 'admin' | OrganiserScope | null;
  ownerEmail: string;
  canManage: boolean;
  organisers: Array<{userId: string; displayTitle?: string | null; name?: string; emailHidden?: boolean; contactRestricted?: boolean; identityRestricted?: boolean; email: string | null; scope: 'admin' | OrganiserScope; permanent: boolean}>;
  invitations: Array<{id: string; name?: string; identityRestricted?: boolean; email: string; scope: OrganiserScope; emailStatus: EmailStatus}>;
}
export type Role = 'organiser' | 'chair' | 'lead_judge' | 'judge' | 'scrutineer' | 'race_official' | 'team_manager' | 'spectator' | 'team_member';
export type Panel = PanelId;
export interface Session { userId: string; email: string }
export interface EventRow { competitionLevel?:CompetitionLevel; id: string; name: string; startsOn: string | null; endsOn?: string | null; ruleset: Ruleset; resultsReleased: boolean;
  /** Naming parts. customName is true for names typed by hand, including every event created before automatic names. */
  city?: string | null; season?: string | null; regionalNumber?: number | null; customName?: boolean }
export interface TeamRow { id: string; eventId: string; number: string; name: string; school: string }
export interface NewTeam { number: string; name: string; school?: string; managerEmail?: string }
export interface RoleRow { name?: string; id: string; eventId: string; userId: string; role: Role; panel: Panel | null; teamId: string | null; email: string | null; coordinator?: boolean }
export type EmailStatus = 'not_sent' | 'sending' | 'sent' | 'failed';
export interface InviteRow { name?: string; id: string; eventId: string; email: string; role: Role; panel: Panel | null; teamId: string | null; emailStatus?: EmailStatus; emailSentAt?: string | null; emailFailure?: 'provider' | 'rate_limit' | null; coordinator?: boolean }
export interface CardRow { id: string; eventId: string; teamId: string; areaId: string; panel: Panel; judgeId: string; status: 'draft' | 'submitted'; reopenedCount: number; scores: Record<string, number>; comments: Record<string, string> }
/** A judge's declared conflict of interest with a team. */
export interface JudgeExemption { eventId: string; judgeId: string; teamId: string; reason: string }
export interface ConflictRow { eventId: string; judgeId: string; teamId: string }
export interface OverrideRow { eventId: string; teamId: string; areaId: string; value: number; reason: string }
export interface PenaltyRow { id: string; eventId: string; teamId: string; points: number; reason: string }
export interface BroadcastEmail {
  id: string;
  eventId: string;
  senderId: string | null;
  senderEmail: string | null;
  audienceType: 'all_judges' | 'panel' | 'specific_judges' | 'emails';
  panel: Panel | null;
  recipientCount: number;
  subject: string;
  category: string | null;
  body: string;
  buttonText: string | null;
  buttonUrl: string | null;
  createdAt: string;
}
export interface NewBroadcastInput {
  audienceType: 'all_judges' | 'panel' | 'specific_judges' | 'emails';
  panel?: Panel | null;
  judgeIds?: string[];
  customEmails?: string[];
  subject: string;
  category?: string;
  body: string;
  buttonText?: string;
  buttonUrl?: string;
}
/** What anyone allowed to see a snapshot gets. The inputs are deliberately absent: see Api.getSnapshotInputs. */
export interface PublicStandings { createdAt: string; rows: Array<Pick<RankRow, 'rank' | 'teamId' | 'number' | 'name' | 'total' | 'tied'>> }
export interface SnapshotRow { id: string; eventId: string; createdAt: string; rulesetId: string; inputHash: string; rows: RankRow[]; released: boolean }
export interface NewSnapshot { rulesetId: string; inputHash: string; inputs: unknown; rows: RankRow[] }

export interface MfaFactor {
  id: string;
  factorType: 'totp';
  status: 'verified' | 'unverified';
  friendlyName?: string;
  createdAt?: string;
}

export interface MfaEnrollResult {
  id: string;
  factorType: 'totp';
  totp: {
    qrCode: string;
    secret: string;
    uri: string;
  };
}

export interface MfaStatus {
  enabled: boolean;
  factors: MfaFactor[];
  currentLevel: 'aal1' | 'aal2' | null;
  nextLevel: 'aal1' | 'aal2' | null;
}

/** 'unauthenticated': no valid session (signed out, token expired). The caller should sign in again; nothing was refused on merit. */
export type ApiErrorCode = 'guide-required' | 'unauthenticated' | 'forbidden' | 'locked' | 'invalid' | 'duplicate' | 'conflict' | 'email-delivery' | 'rate-limited' | 'invalid-auth' | 'not-found' | 'network' | 'unknown';

export class ApiError extends Error {
  constructor(public code: ApiErrorCode, message: string, public detailCode?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

import type { Car, Inspection, Measurements } from '../technical';

export interface TeamConcern {
  id: string; eventId: string; teamId: string; panel: Panel; message: string;
  status: 'open' | 'resolved'; response: string; createdAt: string;
  /** Who sent it: the sender's account name, or `Team manager`. */
  sentBy: string;
}
export interface InspectionScope {revision: number; articles: string[] | null; locked: boolean}
export interface Api {
  /** Paddock Pass: a team's passes, creating any that are missing. */
  teamPasses(eventId: string, teamId: string): Promise<import('./passes').TeamPasses>;
  /** `sourceHash` is the pass's `sourceHash` as read before the copy was made, so a picture changed meanwhile is noticed. */
  setPassPortrait(passId: string, jpegBase64: string, sourceHash?: string | null): Promise<void>;
  setManagerPassName(passId: string, name: string): Promise<void>;
  /** A fresh single-use token for the student's link. Cancels any earlier link and the phone that held the pass. */
  passLink(passId: string): Promise<string>;
  /** The signed-in person's own ID card(s) at the event. */
  myPass(eventId: string): Promise<import('./passes').MyPass>;
  /** A single-use link for the caller's own pass. It takes the pass off whichever phone held it. */
  myPassLink(passId: string): Promise<string>;
  resetPass(passId: string): Promise<void>;
  /** A secret that lets this phone show the pass. */
  presentPass(passId: string): Promise<string>;
  checkPass(eventId: string, code: string, options?: import('./passes').CheckOptions): Promise<import('./passes').PassCheckResult>;
  doorList(eventId: string): Promise<import('./passes').DoorList>;
  doorPortraits(eventId: string, after?: string | null): Promise<Array<{ id: string; portrait: string }>>;
  recordPassChecks(eventId: string, checks: import('./passes').QueuedCheck[]): Promise<number>;
  passArrivals(eventId: string): Promise<import('./passes').PassArrivals>;
  passPulseKey(eventId: string): Promise<string>;
  /** The server's clock in milliseconds, so codes and the sync pulse stay right on a device whose own clock is wrong. */
  passClock(): Promise<number>;
  submissionGuideState(eventId: string): Promise<import('./submission-guide').SubmissionGuideState>;
  recordSubmissionGuideProgress(eventId: string, position: number): Promise<import('./submission-guide').SubmissionGuideState>;
  schedulingState(eventId:string):Promise<ScheduleState>;
  saveSchedule(eventId:string,revision:number,document:ScheduleDoc):Promise<void>;
  publishSchedule(eventId:string,revision:number):Promise<void>;
  mySchedule(eventId:string):Promise<TeamSchedule>;
  sendSubmissionConfirmation(eventId:string,teamId:string,kind:import('./submissions').PortfolioKind,revision:number):Promise<void>;
  submissionState(eventId:string):Promise<SubmissionState>;
  saveSubmissionRules(eventId:string,revision:number,rules:SubmissionRule[]):Promise<void>;
  listTeamFiles(eventId: string): Promise<TeamFile[]>;
  uploadTeamFile(eventId: string, teamId: string, revision: number, input: TeamFileInput): Promise<void>;
  downloadTeamFile(eventId: string, id: string): Promise<TeamFile & {base64:string}>;
  getInspectionScope(eventId: string): Promise<InspectionScope>;
  saveInspectionScope(eventId: string, revision: number, articles: string[] | null): Promise<InspectionScope>;
  queueRaceFollowup(eventId: string, id: string, revision: number, mode: 'swap' | 'rerun'): Promise<RaceHeat>;
  listTeamConcerns(eventId: string): Promise<TeamConcern[]>;
  submitTeamConcern(eventId: string, teamId: string, panel: Panel, message: string): Promise<void>;
  resolveTeamConcern(eventId: string, id: string, response: string): Promise<void>;
  getSession(): Promise<Session | null>;
  signIn(email: string): Promise<void>;
  signInWithPassword(email: string, password: string): Promise<void>;
  verifyEmailCode(email: string, code: string): Promise<void>;
  verifyEmailLink(tokenHash: string): Promise<void>;
  signOut(): Promise<void>;
  onAuthChange(cb: (s: Session | null) => void): () => void;
  getMfaStatus(): Promise<MfaStatus>;
  enrollTotp(friendlyName?: string): Promise<MfaEnrollResult>;
  verifyTotp(factorId: string, code: string): Promise<void>;
  unenrollTotp(factorId: string): Promise<void>;
  claimInvitations(): Promise<number>;
  listEvents(): Promise<EventRow[]>;
  canCreateEvent(): Promise<boolean>;
  platformAccess(): Promise<PlatformAccess>;
  /** The permanent owner's hide mode: while on, the owner's screens show only the Test Event. False for everyone else. */
  getOwnerHideMode(): Promise<boolean>;
  /** Permanent owner only. */
  setOwnerHideMode(on: boolean): Promise<void>;
  inviteOrganiser(email: string, scope: OrganiserScope, options?: {name?: string; hidden?: boolean}): Promise<void>;
  setOrganiserVisibility(userId: string, name: string, hidden: boolean): Promise<void>;
  removeOrganiser(userId: string): Promise<void>;
  withdrawOrganiserInvitation(invitationId: string): Promise<void>;
  createEvent(i: NewEvent): Promise<EventRow>;
  /** Creates every event or none, naming and numbering them automatically. */
  createEvents(items: NamedEventInput[]): Promise<EventRow[]>;
  /** Organisers and Chairs only. */
  renameEvent(eventId: string, i: EventNameInput): Promise<EventRow>;
  /** Organisers and Chairs set the first and last day. No last day means a single day; at most seven days in all. */
  setEventDates(eventId: string, i: { startsOn: string; endsOn: string | null }): Promise<EventRow>;
  /** Invites one person to several events, sending a single email; signing in claims every invitation. */
  inviteToEvents(eventIds: string[], i: { name?: string; email: string; role: BatchRole }): Promise<BatchOutcome[]>;
  eventBranding(eventId:string):Promise<EventBranding>;
  /** Restorable deletion; confirmation must exactly match the event's current name. Organisers only. */
  deleteEvent(eventId: string, confirmation: string): Promise<void>;
  listDeletedEvents(): Promise<EventRow[]>;
  restoreEvent(eventId: string): Promise<void>;
  getEvent(id: string): Promise<EventRow | null>;
  setReleased(eventId: string, released: boolean): Promise<void>;
  myRoles(eventId: string): Promise<RoleRow[]>;
  listRoles(eventId: string): Promise<RoleRow[]>;
  listInvitations(eventId: string): Promise<InviteRow[]>;
  invite(eventId: string, i: { name?: string; email: string; role: Role; panel?: Panel; teamId?: string }): Promise<void>;
  /** null teams means the entire panel; selected team ids replace only that panel's scope. */
  listJudgeExemptions(eventId: string): Promise<JudgeExemption[]>;
  setJudgeExemption(eventId: string, userId: string, teamId: string, exempt: boolean, reason?: string): Promise<void>;
  setJudgeAssignment(eventId: string, userId: string, panel: Panel, teamIds: string[] | null): Promise<void>;
  setJudgeName(eventId: string, userId: string, name: string): Promise<void>;
  removeRole(roleId: string): Promise<void>;
  /** Everyone on the team side: coordinators, team managers and students. Staff see every team; a team manager sees their own (pass the team). */
  listTeamAccounts(eventId: string, teamId?: string): Promise<TeamAccount[]>;
  /** Adds a student account (no accountId) or corrects one. Returns the account id. */
  saveTeamAccount(eventId: string, teamId: string, input: { accountId?: string; name: string; email: string }): Promise<string>;
  removeTeamAccount(accountId: string): Promise<void>;
  /** Matches an account to a student pass, or with null unmatches it. A hand match sticks until the account's name or address changes. */
  setTeamAccountPass(accountId: string, passId: string | null): Promise<void>;
  /** Checks a sheet of accounts (dryRun) or applies it. A real run with any bad row rejects with an 'invalid' ApiError and writes nothing. Staff only. */
  importTeamAccounts(eventId: string, rows: AccountImportRow[], dryRun: boolean): Promise<AccountImportResult>;
  removeInvitation(inviteId: string): Promise<void>;
  sendInvitation(inviteId: string): Promise<void>;
  queueReactionRaces(eventId: string): Promise<void>;
  getRacingSetup(eventId: string): Promise<RacingSetup>;
  saveRacingSetup(eventId: string, revision: number, input: RacingSetupInput): Promise<RacingSetup>;
  listRaces(eventId: string): Promise<RaceHeat[]>;
  saveRace(eventId: string, id: string, revision: number, input: RaceInput): Promise<RaceHeat>;
  getTiming(eventId: string): Promise<TimingState | null>;
  pairTiming(eventId: string): Promise<TimingPair>;
  listTeams(eventId: string): Promise<TeamRow[]>;
  drawLotsState(eventId:string):Promise<DrawLotsState>;
  applyTeamNumberDraw(eventId:string,version:string,assignments:TeamNumberAssignment[]):Promise<void>;
  applyJudgeDraw(eventId:string,version:string,panel:Panel,assignments:JudgeLotAssignment[]):Promise<void>;
  createTeam(eventId: string, i: NewTeam): Promise<TeamRow>;
  listTeamContacts(eventId: string): Promise<TeamContact[]>;
  setTeamContact(eventId: string, teamId: string, email: string): Promise<void>;
  resultMailState(eventId: string): Promise<ResultMailState>;
  saveAward(eventId: string, title: string, teamId: string): Promise<void>;
  removeAward(awardId: string): Promise<void>;
  confirmAwards(eventId: string): Promise<void>;
  previewResultsPacket(eventId: string, teamId: string): Promise<ResultsPacket>;
  sendTeamResults(eventId: string, teamId: string, selection: ResultMailSelection): Promise<'sent' | 'already_sent'>;
  acknowledgeResultRetry(eventId: string, teamId: string, selection: ResultMailSelection): Promise<void>;
  /** Chair/Organiser only. Exact team number required; submitted cards and released results block deletion. */
  deleteTeam(eventId: string, teamId: string, confirmation: string): Promise<void>;
  /** All rows are validated and inserted together. Duplicate numbers reject the entire batch. */
  importTeams(eventId: string, teams: NewTeam[]): Promise<TeamRow[]>;
  /** 'locked' once the judge has a submitted card for the team, or while results are released. */
  declareConflict(eventId: string, teamId: string): Promise<void>;
  myConflicts(eventId: string): Promise<string[]>;
  /** Every declared conflict the caller may see: the Chair and Organiser see all, a judge only their own. */
  listConflicts(eventId: string): Promise<ConflictRow[]>;
  openCard(eventId: string, teamId: string, areaId: string): Promise<CardRow>;
  /**
   * Upserts one criterion's score. `comment` undefined leaves any existing comment unchanged (a brand-new score row
   * starts with ''); a string, including '', replaces it.
   */
  saveScore(cardId: string, criterionId: string, score: number, comment?: string): Promise<void>;
  getReview(cardId: string): Promise<CardReview>;
  saveReview(cardId: string, review: CardReview): Promise<void>;
  listFeedback(eventId: string): Promise<FeedbackRow[]>;
  /** Submitted nominations visible to the Chair and the corresponding panel lead only. */
  listNominations(eventId: string): Promise<NominationRow[]>;
  submitCard(cardId: string): Promise<void>;
  reopenCard(cardId: string, reason: string): Promise<void>;
  listCards(eventId: string): Promise<CardRow[]>;
  listOverrides(eventId: string): Promise<OverrideRow[]>;
  setOverride(eventId: string, teamId: string, areaId: string, value: number, reason: string): Promise<void>;
  /** Chair only. 'locked' while results are released; no such override (or not yours to remove) is 'forbidden'. */
  removeOverride(eventId: string, teamId: string, areaId: string): Promise<void>;
  listPenalties(eventId: string): Promise<PenaltyRow[]>;
  addPenalty(eventId: string, teamId: string, points: number, reason: string): Promise<void>;
  /** Chair only. 'locked' while results are released. A row that does not exist or is not yours to remove is 'forbidden'. */
  removePenalty(penaltyId: string): Promise<void>;
  publishSnapshot(eventId: string, s: NewSnapshot): Promise<SnapshotRow>;
  latestSnapshot(eventId: string): Promise<SnapshotRow | null>;
  publicStandings(eventId: string): Promise<PublicStandings | null>;
  releasedResults(eventId: string): Promise<SnapshotRow | null>;
  /** The inputs a snapshot was computed from (every judge's cards, overrides, penalties). Chair and Organiser only. */
  getSnapshotInputs(snapshotId: string): Promise<unknown>;
  listInspections(eventId: string): Promise<Inspection[]>;
  getInspection(eventId: string, teamId: string, car: Car): Promise<Inspection | null>;
  saveInspection(eventId: string, teamId: string, car: Car, measurements: Measurements, notes?: Record<string, string>): Promise<Inspection>;
  submitInspection(inspectionId: string): Promise<void>;
  reopenInspection(inspectionId: string, reason: string): Promise<void>;
  listBroadcasts(eventId: string): Promise<BroadcastEmail[]>;
  sendBroadcast(eventId: string, input: NewBroadcastInput): Promise<BroadcastEmail>;
  listTeamPhotos(eventId: string): Promise<TeamPhoto[]>;
  downloadTeamPhoto(eventId: string, teamId: string, which: 'original' | 'processed' | 'approved'): Promise<{ mime: string; name: string; size: number; width?: number; height?: number; base64: string }>;
  uploadTeamPhoto(eventId: string, teamId: string, revision: number, input: TeamPhotoUploadInput): Promise<{ photoId: string; revision: number; version: number; status: string }>;
  queuePhotoProcessing(eventId: string, teamId: string): Promise<{ jobId: string; status: string }>;
  queueBulkPhotoProcessing(eventId: string, teamIds?: string[]): Promise<{ queued: number }>;
  completePhotoProcessing(jobId: string, status: 'completed' | 'failed', cutoutBase64?: string, error?: string): Promise<boolean>;
  approveTeamPhoto(eventId: string, teamId: string, notes?: string): Promise<{ teamId: string; approvalStatus: string; approvedAt: string }>;
  rejectTeamPhoto(eventId: string, teamId: string, reason?: string): Promise<{ teamId: string; approvalStatus: string }>;
  uploadCorrectedTeamPhoto(eventId: string, teamId: string, input: { base64: string; notes?: string }): Promise<{ teamId: string; approvalStatus: string; isManual: boolean }>;
  restoreTeamPhotoVersion(eventId: string, teamId: string, historyId: string): Promise<{ teamId: string; restoredVersion: number; approvalStatus: string }>;
  listTeamPhotoHistory(eventId: string, teamId: string): Promise<TeamPhotoHistoryItem[]>;
  deleteTeamPhoto(eventId: string, teamId: string): Promise<void>;
  getBroadcastTeamPhoto(eventId: string, teamId: string): Promise<BroadcastPhoto>;
  /**
   * The key that opens this event's big screen on another device, and the number of the last screen state published
   * (0 when none has been). Organisers and the Chair only. Null where there is no shared backend to carry it.
   */
  showScreenLink(eventId: string): Promise<{ key: string; n: number } | null>;
  /** Hands what is on the big screen to the devices following the screen link. */
  publishShowScreen(eventId: string, n: number, state: Record<string, unknown>): Promise<void>;
  teamBrandingProfile(eventId:string,teamId:string):Promise<TeamBrandingProfile>;
  downloadTeamBrandAsset(eventId:string,teamId:string,key:string,version:string):Promise<BrandingAssetFile>;
  /** The team's nominated driver, or null. Readable by the team and event staff. */
  teamDriver(eventId: string, teamId: string): Promise<TeamDriver | null>;
  /** The team's manager, the Organiser or the Chair. Null clears the nomination. The member must be on the team's member list. */
  setTeamDriver(eventId: string, teamId: string, memberId: string | null): Promise<TeamDriver | null>;
  /** Every team with its driver. Organiser, Chair and spectator only. */
  listEventDrivers(eventId: string): Promise<EventDriverRow[]>;
  /** A nominated driver's portrait. Organiser, Chair and spectator only. */
  downloadDriverPortrait(eventId: string, teamId: string): Promise<DriverPortrait>;
  getCompulsoryAssets(eventId: string, teamId: string): Promise<TeamCompulsoryAssets>;
  saveTeamColours(eventId: string, teamId: string, colours: TeamColours, revision?: number): Promise<TeamColours>;
  saveTeamMemberPortraits(eventId: string, teamId: string, members: TeamMemberPortrait[], revision?: number): Promise<TeamMemberPortrait[]>;
  /** Records the team's school. This is the same school shown in results and reports, not a separate copy. */
  saveSchoolName(eventId: string, teamId: string, name: string, revision?: number): Promise<string>;
  uploadCompulsoryAsset(eventId: string, teamId: string, key: CompulsoryAssetKey, file: { name: string; mime: string; base64: string }, revision?: number): Promise<StoredCompulsoryFile>;
  downloadCompulsoryAsset(eventId: string, teamId: string, key: CompulsoryAssetKey): Promise<StoredCompulsoryFile>;
  deleteCompulsoryAsset(eventId: string, teamId: string, key: CompulsoryAssetKey): Promise<void>;
}
