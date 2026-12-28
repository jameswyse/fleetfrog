import { createHash, randomUUID } from "node:crypto";

import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Schema,
  type Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { SqlClient } from "effect/sql";

import { ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  CannotChangeOwnRole,
  EmailTaken,
  LastAdmin,
  RoleManagedByGroup,
  UserNotFound,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import { Role, StorageAllowance, UserId } from "@fleetfrog/protocol/domain/user";

import { AuditLog } from "../activity/auditLog.ts";
import { isStorageError, type StorageError } from "../persistence/storageFailure.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { isLinkedToProvider } from "./isLinkedToProvider.ts";

import type { AccountField, HubEvent } from "@fleetfrog/protocol/domain/hubEvent";
import type { AuthSettings, Avatar, Email, User } from "@fleetfrog/protocol/domain/user";

const Timestamp = Schema.DateTimeUtcFromString;

const UserRow = Schema.Struct({
  id: UserId,
  email: Schema.String,
  display_name: Schema.String,
  role: Role,
  allowance: StorageAllowance,
  password_hash: Schema.NullOr(Schema.String),
  oidc_issuer: Schema.NullOr(Schema.String),
  oidc_subject: Schema.NullOr(Schema.String),
  provider_name: Schema.NullOr(Schema.String),
  provider_picture: Schema.NullOr(Schema.String),
  tailscale_login: Schema.NullOr(Schema.String),
  avatar_id: Schema.NullOr(Schema.String),
  created_at: Timestamp,
  last_signed_in_at: Schema.NullOr(Timestamp),
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(UserRow));

const decodeAvatars = Schema.decodeUnknownEffect(Schema.Array(UploadedImage));

export interface UserRecord {
  readonly id: UserId;
  readonly email: string;
  readonly displayName: string;
  readonly role: Role;
  readonly storageAllowanceBytes: number | null;
  readonly passwordHash: string | null;
  readonly oidc: { readonly issuer: string; readonly subject: string } | null;
  readonly providerName: string | null;
  readonly providerPicture: string | null;
  readonly tailscaleLogin: string | null;
  readonly avatarId: string | null;
  readonly createdAt: DateTime.Utc;
  readonly lastSignedInAt: DateTime.Utc | null;
}

interface ProviderIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly email: Email;
  readonly name: string | null;
  readonly picture: string | null;
  readonly groupRole: Role | null;
}

interface ProviderSignIn extends ProviderIdentity {
  readonly emailVerified: boolean;
  readonly activating: boolean;
}

interface SignedInFromProvider {
  readonly user: UserRecord;
  readonly roleChanged: boolean;
}

interface TailnetUser {
  readonly login: string;
  readonly email: Email;
  readonly name: string;
}

class ProviderAccountTaken extends Schema.TaggedError<
  ProviderAccountTaken,
  { readonly brand: unique symbol }
>()("ProviderAccountTaken", {}) {}

export class TailscaleLoginTaken extends Schema.TaggedError<
  TailscaleLoginTaken,
  { readonly brand: unique symbol }
>()("TailscaleLoginTaken", { email: Schema.String }) {}

export class LinkedToAnotherTailscaleLogin extends Schema.TaggedError<
  LinkedToAnotherTailscaleLogin,
  { readonly brand: unique symbol }
>()("LinkedToAnotherTailscaleLogin", { login: Schema.String }) {}

function toRecord(row: typeof UserRow.Type) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    storageAllowanceBytes: row.allowance,
    passwordHash: row.password_hash,
    oidc:
      row.oidc_issuer === null || row.oidc_subject === null
        ? null
        : { issuer: row.oidc_issuer, subject: row.oidc_subject },
    providerName: row.provider_name,
    providerPicture: row.provider_picture,
    tailscaleLogin: row.tailscale_login,
    avatarId: row.avatar_id,
    createdAt: row.created_at,
    lastSignedInAt: row.last_signed_in_at,
  };
}

function changedFields(fields: ReadonlyArray<readonly [AccountField, boolean]>) {
  return fields.flatMap(([field, changed]) => (changed ? [field] : []));
}

function avatarOf(record: UserRecord, picture: string | null, gravatar: boolean) {
  if (picture !== null) {
    return { _tag: "Provider", url: picture } satisfies Avatar;
  }

  if (record.avatarId !== null) {
    return { _tag: "Uploaded", id: record.avatarId } satisfies Avatar;
  }

  return (
    gravatar
      ? { _tag: "Gravatar", hash: createHash("sha256").update(record.email).digest("hex") }
      : { _tag: "None" }
  ) satisfies Avatar;
}

export function describeUser(
  record: UserRecord,
  settings: AuthSettings,
  { providerInUse }: { readonly providerInUse: boolean },
): User {
  const linkedToProvider = isLinkedToProvider(record.oidc?.issuer ?? null, settings);
  const followsProvider = providerInUse && linkedToProvider;
  const providerName = followsProvider ? record.providerName : null;
  const picture = followsProvider ? record.providerPicture : null;

  return {
    id: record.id,
    email: record.email,
    displayName: providerName ?? record.displayName,
    role: record.role,
    storageAllowanceBytes: record.storageAllowanceBytes,
    avatar: avatarOf(record, picture, settings.gravatar),
    displayNameFromProvider: providerName !== null,
    hasPassword: record.passwordHash !== null,
    linkedToProvider,
    linkedToTailscale: record.tailscaleLogin !== null,
    createdAt: record.createdAt,
    lastSignedInAt: record.lastSignedInAt,
  };
}

const GithubViewer = Schema.Struct({
  user: UserId,
  id: Schema.NullOr(Schema.String),
  login: Schema.NullOr(Schema.String),
  sole: Schema.Boolean,
});
export type GithubViewer = typeof GithubViewer.Type;

export class UserStore extends Context.Service<
  UserStore,
  {
    readonly watch: Stream.Stream<ReadonlyArray<User>, StorageError>;
    readonly githubViewer: (user: UserId) => Stream.Stream<GithubViewer | null, StorageError>;
    readonly linkGithub: (
      user: UserId,
      account: { readonly id: string; readonly login: string } | null,
    ) => Effect.Effect<void, StorageError>;
    readonly records: Effect.Effect<ReadonlyArray<UserRecord>, StorageError>;
    readonly describe: (record: UserRecord) => Effect.Effect<User, StorageError>;
    readonly find: (id: UserId) => Effect.Effect<UserRecord, StorageError | UserNotFound>;
    readonly passwordIsCurrent: (verified: UserRecord) => Effect.Effect<boolean, StorageError>;
    readonly ownerIsStillConfirmed: (
      confirmed: Pick<UserRecord, "id" | "passwordHash" | "tailscaleLogin">,
    ) => Effect.Effect<boolean, StorageError>;
    readonly findByEmail: (email: Email) => Effect.Effect<Option.Option<UserRecord>, StorageError>;
    readonly create: (user: {
      readonly email: Email;
      readonly displayName: string;
      readonly role: Role;
      readonly storageAllowanceBytes?: number | null;
      readonly passwordHash: string | null;
    }) => Effect.Effect<UserRecord, StorageError | EmailTaken>;
    readonly update: (update: {
      readonly userId: UserId;
      readonly email: Email;
      readonly displayName: string | undefined;
      readonly role: Role;
      readonly storageAllowanceBytes?: number | null;
      readonly actorId: UserId | null;
    }) => Effect.Effect<
      ReadonlyArray<AccountField>,
      | StorageError
      | UserNotFound
      | EmailTaken
      | LastAdmin
      | RoleManagedByGroup
      | CannotChangeOwnRole
    >;
    readonly setPasswordHash: (update: {
      readonly userId: UserId;
      readonly passwordHash: string;
    }) => Effect.Effect<void, StorageError | UserNotFound>;
    readonly setDisplayName: (update: {
      readonly userId: UserId;
      readonly displayName: string;
    }) => Effect.Effect<void, StorageError | UserNotFound>;
    readonly setAvatar: (update: {
      readonly userId: UserId;
      readonly avatar: UploadedImage | null;
    }) => Effect.Effect<void, StorageError | UserNotFound>;
    readonly findAvatar: (id: string) => Effect.Effect<Option.Option<UploadedImage>, StorageError>;
    readonly prepareRemoval: (
      userId: UserId,
      onRemoved: Effect.Effect<void, StorageError>,
      requestId?: string,
    ) => Effect.Effect<
      {
        readonly finish: Effect.Effect<
          void,
          StorageError | UserNotFound | LastAdmin | ProjectsUnavailable
        >;
      },
      StorageError | UserNotFound | LastAdmin | ProjectsUnavailable,
      Scope.Scope
    >;
    readonly remove: (
      userId: UserId,
      onRemoved: Effect.Effect<void, StorageError>,
    ) => Effect.Effect<void, StorageError | UserNotFound | LastAdmin | ProjectsUnavailable>;
    readonly recordSignIn: (userId: UserId) => Effect.Effect<void, StorageError>;
    readonly signInFromProvider: (
      identity: ProviderSignIn,
    ) => Effect.Effect<SignedInFromProvider, StorageError | EmailTaken>;
    readonly linkProvider: (link: {
      readonly userId: UserId;
      readonly identity: ProviderIdentity;
    }) => Effect.Effect<
      SignedInFromProvider,
      StorageError | UserNotFound | EmailTaken | ProviderAccountTaken
    >;
    readonly signInFromTailscale: (
      identity: TailnetUser,
    ) => Effect.Effect<UserRecord, StorageError | EmailTaken>;
    readonly unlinkTailscale: (userId: UserId) => Effect.Effect<void, StorageError | UserNotFound>;
    readonly linkTailscale: (link: {
      readonly userId: UserId;
      readonly login: string;
    }) => Effect.Effect<
      void,
      StorageError | UserNotFound | TailscaleLoginTaken | LinkedToAnotherTailscaleLogin
    >;
  }
>()("fleetfrog/UserStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const auth = yield* AuthSettingsStore;
      const projects = yield* ProjectStore;
      const audit = yield* AuditLog;

      const selectUsers = sql`
        select users.*, users.storage_allowance_bytes::float8 as allowance, user_avatars.id as avatar_id
        from users left join user_avatars on user_avatars.user_id = users.id
      `;

      const records = sql`${selectUsers} order by users.created_at`.pipe(
        Effect.flatMap(decodeRows),
        Effect.map((rows) => rows.map(toRecord)),
      );

      const changed = yield* SubscriptionRef.make(0);

      const lockUsers = sql`lock table users in share row exclusive mode`;

      const write = <A, E>(effect: Effect.Effect<A, E>) =>
        lockUsers.pipe(
          Effect.andThen(effect),
          sql.withTransaction,
          Effect.tap(() => sql.afterCommit(SubscriptionRef.update(changed, (n) => n + 1))),
          Effect.uninterruptible,
        );

      const find = Effect.fn("UserStore.find")(function* (id: UserId) {
        const [record] = yield* sql`${selectUsers} where users.id = ${id}`.pipe(
          Effect.flatMap(decodeRows),
        );

        if (record === undefined) {
          return yield* new UserNotFound({ userId: id });
        }

        return toRecord(record);
      });

      const insertUser = Effect.fnUntraced(function* (
        user: { readonly id: UserId } & Readonly<Record<string, string | number | null>>,
      ) {
        yield* sql`insert into users ${sql.insert(user)}`;
        yield* sql`update machines set owner = ${user.id}
          where owner is null and not exists (select 1 from users where id <> ${user.id})`;
      });

      const recordAtSignIn = Effect.fnUntraced(function* (
        userId: UserId,
        change:
          | Omit<Extract<HubEvent, { _tag: "AccountCreated" }>, "userId" | "name">
          | Omit<Extract<HubEvent, { _tag: "AccountChanged" }>, "userId" | "name">,
      ) {
        if (change._tag === "AccountChanged" && change.fields.length === 0) {
          return;
        }

        const person = yield* audit.person(userId);

        if (person === null) {
          return;
        }

        const groupChangedRole = change._tag === "AccountChanged" && change.roleFrom !== undefined;
        yield* audit.record({ ...change, ...person }, groupChangedRole ? null : person);
      });

      const saveTailscaleLogin = Effect.fnUntraced(function* (
        { id, role }: UserRecord,
        login: string,
      ) {
        yield* sql`update users set tailscale_login = ${login} where id = ${id}`;
        yield* recordAtSignIn(id, { _tag: "AccountChanged", role, fields: ["Tailscale"] });
      });

      const providerColumns = ({ email, issuer, subject, name, picture }: ProviderIdentity) => ({
        email,
        oidc_issuer: issuer,
        oidc_subject: subject,
        provider_name: name,
        provider_picture: picture,
      });

      const emailTaken = (email: string, except: UserId | null) =>
        records.pipe(
          Effect.map((all) => all.some((record) => record.email === email && record.id !== except)),
        );

      const otherAdmins = (userId: UserId) =>
        records.pipe(
          Effect.map(
            (all) =>
              all.filter(
                (record) =>
                  record.role === "admin" &&
                  record.id !== userId &&
                  !projects.removing.has(record.id),
              ).length,
          ),
        );

      const followProvider = Effect.fnUntraced(function* (
        existing: UserRecord,
        identity: ProviderIdentity,
        assignedRole: Role | null,
        roleFromGroup: boolean,
      ) {
        const demotesLastAdmin =
          existing.role === "admin" &&
          assignedRole === "user" &&
          (yield* otherAdmins(existing.id)) === 0;

        const role = demotesLastAdmin ? existing.role : (assignedRole ?? existing.role);
        const roleChanged = existing.role !== role;

        if (demotesLastAdmin) {
          yield* Effect.logWarning(
            "Kept the last admin an admin although the provider's group would make them a user",
          ).pipe(Effect.annotateLogs({ userId: existing.id }));
        }

        yield* sql`update users set ${sql.update({ ...providerColumns(identity), role })} where id = ${existing.id}`;
        yield* recordAtSignIn(existing.id, {
          _tag: "AccountChanged",
          role,
          fields: changedFields([
            [
              "Name",
              (existing.providerName ?? existing.displayName) !==
                (identity.name ?? existing.displayName),
            ],
            ["Email", existing.email !== identity.email],
            ["Role", roleChanged && !roleFromGroup],
            [
              "Provider",
              existing.oidc?.issuer !== identity.issuer ||
                existing.oidc.subject !== identity.subject,
            ],
          ]),
        });

        if (roleChanged && roleFromGroup) {
          yield* recordAtSignIn(existing.id, {
            _tag: "AccountChanged",
            role,
            fields: ["Role"],
            roleFrom: "ProviderGroup",
          });
        }

        return { id: existing.id, roleChanged };
      });

      const signedInFromProvider = ({
        id,
        roleChanged,
      }: {
        readonly id: UserId;
        readonly roleChanged: boolean;
      }) =>
        find(id).pipe(
          Effect.catchTag("UserNotFound", Effect.die),
          Effect.map((user) => ({ user, roleChanged })),
        );

      const checkRemoval = Effect.fnUntraced(function* (userId: UserId) {
        const record = yield* find(userId);

        if (record.role === "admin" && (yield* otherAdmins(userId)) === 0) {
          return yield* new LastAdmin();
        }

        return undefined;
      });

      const prepareRemoval = Effect.fn("UserStore.prepareRemoval")(function* (
        userId: UserId,
        onRemoved: Effect.Effect<void, StorageError>,
        requestId?: string,
      ) {
        const removal = yield* sql.withTransaction(
          lockUsers.pipe(
            Effect.andThen(checkRemoval(userId)),
            Effect.andThen(projects.beginRemoval(userId, requestId)),
          ),
        );

        const finish = Effect.gen(function* () {
          for (const { projectId, revision } of yield* removal.projects) {
            yield* projects
              .execute(removal, {
                _tag: "Delete",
                projectId,
                revision,
                commandId: randomUUID(),
              })
              .pipe(
                Effect.timeout("10 seconds"),
                Effect.catchIf(
                  (error) => !isStorageError(error),
                  (error) =>
                    Effect.logWarning("Could not delete an account's project.").pipe(
                      Effect.annotateLogs({ reason: error._tag }),
                      Effect.andThen(Effect.fail(new ProjectsUnavailable())),
                    ),
                ),
              );
          }

          return yield* write(
            Effect.gen(function* () {
              yield* sql`select id from users where id=${userId} for update`;
              yield* checkRemoval(userId);

              if ((yield* sql`select 1 from projects where owner=${userId} limit 1`).length) {
                return yield* new ProjectsUnavailable();
              }

              yield* sql`delete from users where id = ${userId}`;

              return yield* onRemoved;
            }),
          );
        });

        return { finish };
      });

      const rolesManagedByGroup = auth.current.pipe(
        Effect.map(({ provider, oidc }) => provider && oidc !== null && oidc.adminGroup !== null),
      );

      const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

      const describe = (record: UserRecord, settings: AuthSettings) =>
        describeUser(record, settings, { providerInUse: !auth.overridden && settings.provider });

      return {
        githubViewer: (user) =>
          SubscriptionRef.changes(changed).pipe(
            Stream.mapEffect(() =>
              sql`select id as "user",github_id as id,github_login as login,
          not exists (select from users where id <> ${user}) as sole from users where id=${user}`.pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(GithubViewer))),
                Effect.map((rows) => rows[0] ?? null),
              ),
            ),
            Stream.withSpan("UserStore.githubViewer"),
          ),
        linkGithub: Effect.fn("UserStore.linkGithub")((user, account) =>
          write(
            sql`update users set github_id=${account?.id ?? null},github_login=${account?.login ?? null} where id=${user}`,
          ).pipe(Effect.asVoid),
        ),
        watch: Stream.zipLatest(
          SubscriptionRef.changes(changed).pipe(Stream.mapEffect(() => records)),
          SubscriptionRef.changes(auth.settings),
        ).pipe(Stream.map(([all, settings]) => all.map((record) => describe(record, settings)))),
        records,
        describe: Effect.fn("UserStore.describe")((record) =>
          auth.current.pipe(Effect.map((settings) => describe(record, settings))),
        ),
        find,
        passwordIsCurrent: Effect.fn("UserStore.passwordIsCurrent")(({ id, email, passwordHash }) =>
          sql`select 1 from users where id = ${id} and email = ${email} and password_hash = ${passwordHash}`.pipe(
            Effect.map((rows) => rows.length > 0),
          ),
        ),
        ownerIsStillConfirmed: Effect.fn("UserStore.ownerIsStillConfirmed")(
          ({ id, passwordHash, tailscaleLogin }) =>
            sql`
              select 1 from users
              where id = ${id}
                and password_hash is not distinct from ${passwordHash}
                and (${tailscaleLogin}::text is null or tailscale_login = ${tailscaleLogin})
            `.pipe(Effect.map((rows) => rows.length > 0)),
        ),
        findByEmail: Effect.fn("UserStore.findByEmail")((email) =>
          sql`${selectUsers} where users.email = ${email}`.pipe(
            Effect.flatMap(decodeRows),
            Effect.map(([row]) => Option.map(Option.fromUndefinedOr(row), toRecord)),
          ),
        ),
        create: Effect.fn("UserStore.create")((user) =>
          write(
            Effect.gen(function* () {
              if (yield* emailTaken(user.email, null)) {
                return yield* new EmailTaken();
              }

              const id = UserId.make(randomUUID());

              yield* insertUser({
                id,
                email: user.email,
                display_name: user.displayName,
                role: user.role,
                storage_allowance_bytes: user.storageAllowanceBytes ?? null,
                password_hash: user.passwordHash,
                created_at: yield* now,
              });

              return yield* find(id).pipe(Effect.catchTag("UserNotFound", Effect.die));
            }),
          ),
        ),
        update: Effect.fn("UserStore.update")(
          ({ userId, email, displayName, role, actorId, storageAllowanceBytes }) =>
            write(
              Effect.gen(function* () {
                const record = yield* find(userId);

                if (yield* emailTaken(email, userId)) {
                  return yield* new EmailTaken();
                }

                const allowance =
                  storageAllowanceBytes === undefined
                    ? record.storageAllowanceBytes
                    : storageAllowanceBytes;

                const roleChanged = record.role !== role;
                const shown = describe(record, yield* auth.current);

                if (roleChanged && actorId !== null && (yield* rolesManagedByGroup)) {
                  return yield* new RoleManagedByGroup();
                }

                if (roleChanged && actorId === userId) {
                  return yield* new CannotChangeOwnRole();
                }

                if (roleChanged && record.role === "admin" && (yield* otherAdmins(userId)) === 0) {
                  return yield* new LastAdmin();
                }

                yield* sql`
                update users set email = ${email}, display_name = ${displayName ?? record.displayName}, role = ${role},storage_allowance_bytes=${allowance}
                where id = ${userId}
              `;

                return changedFields([
                  ["Name", displayName !== undefined && shown.displayName !== displayName],
                  ["Email", record.email !== email],
                  ["Role", roleChanged],
                  ["StorageAllowance", record.storageAllowanceBytes !== allowance],
                ]);
              }),
            ),
        ),
        setPasswordHash: Effect.fn("UserStore.setPasswordHash")(({ userId, passwordHash }) =>
          write(
            find(userId).pipe(
              Effect.andThen(
                sql`update users set password_hash = ${passwordHash} where id = ${userId}`,
              ),
            ),
          ),
        ),
        setDisplayName: Effect.fn("UserStore.setDisplayName")(({ userId, displayName }) =>
          write(
            find(userId).pipe(
              Effect.andThen(
                sql`update users set display_name = ${displayName} where id = ${userId}`,
              ),
            ),
          ),
        ),
        setAvatar: Effect.fn("UserStore.setAvatar")(({ userId, avatar }) =>
          write(
            Effect.gen(function* () {
              yield* find(userId);

              if (avatar === null) {
                yield* sql`delete from user_avatars where user_id = ${userId}`;
              } else {
                yield* sql`insert into user_avatars ${sql.insert({
                  user_id: userId,
                  id: createHash("sha256").update(avatar.data).digest("hex"),
                  media_type: avatar.mediaType,
                  data: avatar.data,
                })} on conflict (user_id) do update set
                  id = excluded.id,
                  media_type = excluded.media_type,
                  data = excluded.data`;
              }
            }),
          ),
        ),
        findAvatar: Effect.fn("UserStore.findAvatar")((id) =>
          sql`select media_type as "mediaType", data from user_avatars where id = ${id} limit 1`.pipe(
            Effect.flatMap(decodeAvatars),
            Effect.map(([avatar]) => Option.fromUndefinedOr(avatar)),
          ),
        ),
        prepareRemoval,
        remove: Effect.fn("UserStore.remove")((userId, onRemoved) =>
          prepareRemoval(userId, onRemoved).pipe(
            Effect.flatMap(({ finish }) => finish),
            Effect.scoped,
          ),
        ),
        signInFromProvider: Effect.fn("UserStore.signInFromProvider")((identity) =>
          write(
            Effect.gen(function* () {
              const all = yield* records;

              const existing =
                all.find(
                  ({ oidc }) =>
                    oidc?.issuer === identity.issuer && oidc.subject === identity.subject,
                ) ??
                all.find(
                  ({ email, oidc }) =>
                    (identity.activating || identity.emailVerified) &&
                    email === identity.email &&
                    (oidc === null || oidc.issuer !== identity.issuer),
                );

              const roleFromGroup = !identity.activating && identity.groupRole !== null;
              const assignedRole = identity.activating ? "admin" : identity.groupRole;

              if (yield* emailTaken(identity.email, existing?.id ?? null)) {
                return yield* new EmailTaken();
              }

              if (existing === undefined) {
                const id = UserId.make(randomUUID());
                const newRole = assignedRole ?? "user";

                yield* insertUser({
                  ...providerColumns(identity),
                  id,
                  display_name: identity.name ?? identity.email.split("@")[0] ?? identity.email,
                  role: newRole,
                  created_at: yield* now,
                });
                yield* recordAtSignIn(id, {
                  _tag: "AccountCreated",
                  role: newRole,
                  ...(roleFromGroup && { roleFrom: "ProviderGroup" }),
                });

                return { id, roleChanged: false };
              }

              return yield* followProvider(existing, identity, assignedRole, roleFromGroup);
            }),
          ).pipe(Effect.flatMap(signedInFromProvider)),
        ),
        linkProvider: Effect.fn("UserStore.linkProvider")(({ userId, identity }) =>
          write(
            Effect.gen(function* () {
              const account = yield* find(userId);
              const { issuer, subject, email, groupRole } = identity;

              const holder = (yield* records).find(
                ({ oidc }) => oidc?.issuer === issuer && oidc.subject === subject,
              );

              if (holder !== undefined && holder.id !== userId) {
                return yield* new ProviderAccountTaken();
              }

              if (yield* emailTaken(email, userId)) {
                return yield* new EmailTaken();
              }

              return yield* followProvider(account, identity, groupRole, groupRole !== null);
            }),
          ).pipe(Effect.flatMap(signedInFromProvider)),
        ),
        signInFromTailscale: Effect.fn("UserStore.signInFromTailscale")((identity) =>
          write(
            Effect.gen(function* () {
              const all = yield* records;
              const linked = all.find(({ tailscaleLogin }) => tailscaleLogin === identity.login);

              if (linked !== undefined) {
                return linked.id;
              }

              const existing = all.find(({ email }) => email === identity.email);

              if (existing !== undefined) {
                if (existing.oidc !== null || existing.tailscaleLogin !== null) {
                  return yield* new EmailTaken();
                }

                yield* saveTailscaleLogin(existing, identity.login);

                return existing.id;
              }

              const id = UserId.make(randomUUID());

              yield* insertUser({
                id,
                email: identity.email,
                display_name: identity.name,
                role: "user",
                tailscale_login: identity.login,
                created_at: yield* now,
              });
              yield* recordAtSignIn(id, { _tag: "AccountCreated", role: "user" });

              return id;
            }),
          ).pipe(Effect.flatMap(find), Effect.catchTag("UserNotFound", Effect.die)),
        ),
        unlinkTailscale: Effect.fn("UserStore.unlinkTailscale")((userId) =>
          write(
            find(userId).pipe(
              Effect.andThen(sql`update users set tailscale_login = null where id = ${userId}`),
              Effect.asVoid,
            ),
          ),
        ),
        linkTailscale: Effect.fn("UserStore.linkTailscale")(({ userId, login }) =>
          write(
            Effect.gen(function* () {
              const account = yield* find(userId);

              if (account.tailscaleLogin === login) {
                return undefined;
              }

              if (account.tailscaleLogin !== null) {
                return yield* new LinkedToAnotherTailscaleLogin({ login: account.tailscaleLogin });
              }

              const holder = (yield* records).find(
                ({ tailscaleLogin }) => tailscaleLogin === login,
              );

              if (holder !== undefined) {
                return yield* new TailscaleLoginTaken({ email: holder.email });
              }

              return yield* saveTailscaleLogin(account, login);
            }),
          ),
        ),
        recordSignIn: Effect.fn("UserStore.recordSignIn")((userId) =>
          write(
            now.pipe(
              Effect.flatMap(
                (at) => sql`update users set last_signed_in_at = ${at} where id = ${userId}`,
              ),
              Effect.asVoid,
            ),
          ),
        ),
      };
    }),
  );
}
