import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { typescriptContract } from "@prisma/orm-family-sql/contract-ts/config-types";
import { defineConfig } from "@prisma/orm-postgres/config";
import {
	defineContract,
	postgres18,
	postgresDriver,
} from "@prisma/orm-postgres/contract-builder";
import { createControlClient } from "@prisma/orm-toolchain/cli/control-api";
import {
	createZodExtension,
	defineZodSchema,
} from "../src/exports/column-types";
import { Profile } from "./fixtures/schemas";

it.each(["ts", "prisma"])(
	"emits separate input/output schema references from %s through the real Prisma control stack",
	async (format) => {
		const extension = extensionFor({
			Profile: defineZodSchema(Profile),
		});
		const contract = defineContract(
			{
				requiredCapabilities: [...postgres18, ...postgresDriver],
				extensions: { zod: extension.pack },
			},
			({ field, model, gen, type }) => ({
				models: {
					User: model("User", {
						fields: {
							id: field.column(type.UuidString()).id().onCreate(gen.uuid()),
							profile: field.column(extension.column("Profile")),
						},
					}).sql({ table: "users" }),
				},
			}),
		);
		const directory = await mkdtemp(join(process.cwd(), ".zod-emit-"));
		try {
			await writeFile(
				join(directory, "contract.prisma"),
				`// use prisma-8
capabilities {
  +postgres18
  +postgresDriver
}
model User {
  id String @id @onCreate(uuid())
  profile zod.Profile
  @@map("users")
}
`,
			);
			const result = await emitContract(
				defineConfig({
					contract:
						format === "prisma"
							? join(directory, "contract.prisma")
							: typescriptContract(contract),
					output: directory,
					extensions: [extension.control],
				}),
			);
			expect(result.ok).toBe(true);
			if (!result.ok) throw new Error(result.failure.summary);
			await writeFile(
				join(directory, "contract.d.ts"),
				result.value.contractDts,
			);
			const dts = result.value.contractDts
				.replaceAll("'", '"')
				.replace(/\s+/g, " ");
			expect(dts).toContain(
				'ZodTypes["zod/json@1"]["schemas"]["Profile"]["input"]',
			);
			expect(dts).toContain(
				'ZodTypes["zod/json@1"]["schemas"]["Profile"]["output"]',
			);
			expect(dts).not.toContain("@internal/");
			await writeFile(
				join(directory, "schemas.ts"),
				`
import type { CodecTypes } from "../src/exports/codec-types";
import type { ZodSchema } from "../src/core/schema";
import type { Profile } from "../test/fixtures/schemas";
export type SchemaTypes = CodecTypes<{ Profile: ZodSchema<typeof Profile> }>;
`,
			);
			await writeFile(
				join(directory, "assertions.ts"),
				`
import type { StorageColumnInputTypes, StorageColumnTypes } from "./contract";
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
export type Input = Assert<Equal<StorageColumnInputTypes["public"]["users"]["profile"], { name: string; age: string }>>;
export type Output = Assert<Equal<StorageColumnTypes["public"]["users"]["profile"], { name: string; age: number }>>;
`,
			);
			await writeFile(
				join(directory, "tsconfig.json"),
				JSON.stringify({
					compilerOptions: {
						target: "ES2022",
						module: "ESNext",
						moduleResolution: "bundler",
						strict: true,
						skipLibCheck: true,
						noEmit: true,
					},
					include: ["*.ts"],
				}),
			);
			execFileSync(
				"pnpm",
				["exec", "tsc", "--project", join(directory, "tsconfig.json")],
				{ encoding: "utf8" },
			);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	},
	20_000,
);

function emitContract(config: ReturnType<typeof defineConfig>) {
	const contract = config.contract;
	if (!contract?.output || !contract.typesModule)
		throw new Error("Expected contract output and typesModule from config");
	return createControlClient(config).emit({
		contractConfig: {
			source: contract.source,
			output: contract.output,
			typesModule: contract.typesModule,
		},
	});
}

function extensionFor<
	const S extends Readonly<
		Record<string, import("../src/core/schema").ZodSchema>
	>,
>(schemas: S) {
	return createZodExtension(schemas, {
		module: "./schemas",
		export: "SchemaTypes",
	});
}

it.each([
	["zod.Missing", false],
	["zod.toString", false],
	["zod.Profile()?", true],
	['zod.Profile("extra")', false],
	['zod.Json("Profile")', false],
	["zod.Profile?", true],
	["ProfileJson?", true],
] as const)("validates DSL field %s", async (fieldType, valid) => {
	const extension = extensionFor({ Profile: defineZodSchema(Profile) });
	const directory = await mkdtemp(join(process.cwd(), ".zod-emit-"));
	try {
		await writeFile(
			join(directory, "contract.prisma"),
			`// use prisma-8
capabilities {
  +postgres18
  +postgresDriver
}
types {
  ProfileJson = zod.Profile
}
model User {
  id String @id
  profile ${fieldType} @default(sql\`{}\`)
  @@map("users")
}
`,
		);
		const result = await emitContract(
			defineConfig({
				contract: join(directory, "contract.prisma"),
				extensions: [extension.control],
			}),
		);
		if (!valid) {
			expect(result.ok).toBe(false);
			return;
		}
		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error(result.failure.summary);
		const contract = JSON.parse(result.value.contractJson);
		const column =
			contract.storage.namespaces.public.entries.table.users.columns.profile;
		expect(column.nullable).toBe(true);
		expect(column.codecId).toBe("zod/json@1");
		const params = column.typeParams;
		expect(params).toEqual(extension.column("Profile").typeParams);
		const codec = extension.descriptor.factory(params)();
		await expect(codec.fromWire('{"name":"Ada","age":"36"}')).resolves.toEqual({
			name: "Ada",
			age: 36,
		});
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
