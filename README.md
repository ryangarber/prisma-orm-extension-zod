# Prisma 8 Zod extension

Zod 4 validation and separate write/read types for PostgreSQL `jsonb` columns, based on Prisma's official Arktype extension.
Requires `@prisma/orm-postgres@^8.0.1`.

```sh
pnpm add prisma-orm-extension-zod
```

## Usage

### Define schemas

Assuming you have a Zod schema such as:

```ts
// schemas.ts
import { z } from "zod";
export const Profile = z.object({
  name: z.string().min(1),
  age: z.string().regex(/^\d+$/).transform(Number),
});
```

### Create the extension

Register your schemas in a single extension instance and share it everywhere (authoring, control, and runtime).
Types are resolved through `CodecTypes<typeof schemas>`; point the extension from the contract to it:

```ts
// zod-extension.ts
import { createZodExtension, defineZodSchema } from "prisma-orm-extension-zod/column-types";
import type { CodecTypes } from "prisma-orm-extension-zod/codec-types";
import { Profile } from "./schemas";

const schemas = { Profile: defineZodSchema(Profile) };
export type SchemaTypes = CodecTypes<typeof schemas>;
export const zodExtension = createZodExtension(schemas, {
  module: "./zod-extension", // relative to emitted contract.d.ts
  export: "SchemaTypes",
});
```

### Register the extension

```ts
// prisma.config.ts
import { definePrismaConfig } from "prisma/config";
import { defineConfig as ormConfig } from "@prisma/orm-postgres/config";
import { zodExtension } from "./zod-extension";

export default definePrismaConfig({
  orm: ormConfig({
    extensions: [zodExtension.control],
    ...
  }),
});
```

```ts
// db.ts
import postgres from "@prisma/orm-postgres/runtime";
import { zodExtension } from "./zod-extension";

export const db = postgres({
  extensions: [zodExtension.runtime],
  ...
});
```

### Use in your contract

#### Prisma DSL

Use `zod.<Key>` in a `.prisma` contract:

```prisma
// use prisma-8

capabilities {
  +postgres18
  +postgresDriver
}

model User {
  id      String @id @onCreate(uuid())
  profile zod.Profile

  @@map("users")
}
```

#### TypeScript

```ts
// contract.ts
import {
  defineContract,
  postgres18,
  postgresDriver,
} from "@prisma/orm-postgres/contract-builder";
import { zodExtension } from "./zod-extension";

export const contract = defineContract(
  {
    requiredCapabilities: [...postgres18, ...postgresDriver],
    extensions: { zod: zodExtension.pack },
  },
  ({ field, model, gen, type }) => ({
    models: {
      User: model("User", {
        fields: {
          id: field.column(type.UuidString()).id().onCreate(gen.uuid()),
          profile: field.column(zodExtension.column("Profile")),
        },
      }).sql({ table: "users" }),
    },
  }),
);
```

### Give it a try

```ts
const user = await db.orm.public.User.create({
  profile: { name: "Ada", age: "36" },
});
console.log(user.profile.age); // 36 (number)
```

## Implementation

### Serialization

This extension stores data directly as plain `jsonb` without any extra wrapping or serialization applied, making it fully compatible with plain `Json` data.
Zod refinements, preprocessors, transforms, codecs, and lazy types all work as expected, and Postgres sees the same data with or without the extension applied.
The one exception is is with NUL characters (`\u0000`); Postgres rejects them, so the extension replaces them with `U+FFFD` instead.

### Hydration

Reads walk the registered Zod schema.
Strings in `z.date()` or `z.instanceof(Date)` positions become `Date` instances.
Strings in `z.instanceof(Temporal.PlainDateTime)` positions become `PlainDateTime` through its `from` method.
All other data types (including optional and nullable values) work just as normal JSON would:

```ts
const Event = z.object({
  createdAt: z.date(),
  note: z.string().optional(),
  result: z.unknown(),
});
// Input: { createdAt: new Date("2026-09-12T00:00:00Z"), note: undefined,
//          result: { at: new Date("2026-09-12T00:00:00Z") } }
// Stored: { "createdAt": "2026-09-12T00:00:00.000Z",
//           "result": { "at": "2026-09-12T00:00:00.000Z" } }
// Read: createdAt is a Date; result.at remains a string; note stays absent.
```

For types that are not JSON-compatible, just give them a codec or transform:


```ts
const Count = z.codec(z.string(), z.bigint(), {
  decode: (value) => BigInt(value),
  encode: (value) => value.toString(),
});
// Input: 9007199254740993n
// Stored: "9007199254740993"
// Read: 9007199254740993n
```

### Limitations

- Async schemas are not supported in some places due to limitations in Prisma.
- Serializer callbacks are not supported.
- Legacy storage decoders are not supported.

## Development

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build

# opt-in integration test:
ZOD_TEST_DATABASE_URL="postgresql://localhost:5432/postgres" pnpm exec vitest run test/postgres.test.ts
```

The integration test creates a throwaway schema, tests writes, reads, and validation, checks the stored `jsonb`, and cleans up after itself.
