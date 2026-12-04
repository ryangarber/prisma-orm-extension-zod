import type { SqlControlExtensionDescriptor } from "@prisma/orm-family-sql/family/control";
import type { SqlRuntimeExtensionDescriptor } from "@prisma/orm-family-sql/runtime";
import { column } from "@prisma/orm-framework/components/codec";
import type { CodecTypes } from "../exports/codec-types";
import {
	ZOD_CODEC_ID,
	ZOD_NATIVE_TYPE,
	ZodCodec,
	ZodDescriptor,
} from "./codec";
import type { ZodSchema } from "./schema";

/** Reuse the same definitions in contract authoring, control, and runtime. No global registry. */
export function createZodExtension<
	const Schemas extends Readonly<Record<string, ZodSchema>>,
>(
	schemas: Schemas,
	typeImport: { readonly module: string; readonly export: string },
) {
	if (
		!typeImport.module ||
		/["'\\\r\n]/.test(typeImport.module) ||
		!/^[A-Za-z_$][\w$]*$/.test(typeImport.export)
	) {
		throw new TypeError("Provide a valid type-map module and named export");
	}
	for (const key of Object.keys(schemas)) {
		if (!/^[A-Za-z_$][\w$]*$/.test(key))
			throw new TypeError("Schema keys must be TypeScript identifiers");
	}
	const reference = Object.freeze({ ...typeImport });
	const registered = Object.freeze({ ...schemas });
	const descriptor = new ZodDescriptor(registered, reference);
	const packBase = {
		kind: "extension",
		id: "zod",
		familyId: "sql",
		targetId: "postgres",
		version: "0.1.0",
		authoring: {
			type: {
				// One constructor per schema, named by its key, which it fixes: since Prisma
				// 8.0.0-rc.26 a type constructor may map an argument only onto a parameter of
				// its data type, and `key` is the codec's own (pg/jsonb declares none). PSL
				// takes one qualifier, so it is written `zod.Profile`.
				zod: schemaConstructors(registered, reference),
			},
		},
		types: {
			codecTypes: {
				codecDescriptors: [descriptor],
				import: {
					package: reference.module,
					named: reference.export,
					alias: "ZodTypes",
				},
			},
			storage: [
				{
					typeId: ZOD_CODEC_ID,
					familyId: "sql",
					targetId: "postgres",
					nativeType: ZOD_NATIVE_TYPE,
				},
			],
		},
	} as const;
	const pack: typeof packBase & {
		readonly __codecTypes?: CodecTypes<Schemas>;
	} = packBase;
	const control: SqlControlExtensionDescriptor<"postgres"> = {
		...pack,
		types: {
			...pack.types,
			codecTypes: {
				...pack.types.codecTypes,
				controlPlaneHooks: {
					[ZOD_CODEC_ID]: {
						expandNativeType: ({ nativeType }: { nativeType: string }) =>
							nativeType,
					},
				},
			},
		},
		create: () => ({ familyId: "sql", targetId: "postgres" }),
	};
	const runtime: SqlRuntimeExtensionDescriptor<"postgres"> = {
		...pack,
		codecs: () => [descriptor],
		create: () => ({ familyId: "sql", targetId: "postgres" }),
	};
	return {
		pack,
		control,
		runtime,
		descriptor,
		column<Key extends keyof Schemas & string>(key: Key) {
			const binding = Object.hasOwn(registered, key)
				? registered[key]
				: undefined;
			if (!binding) throw new Error(`Missing Zod schema: ${key}`);
			return column(
				() =>
					new ZodCodec<Schemas[Key]["schema"]>(
						descriptor,
						binding as ZodSchema<Schemas[Key]["schema"]>,
					),
				ZOD_CODEC_ID,
				{ key, module: reference.module, export: reference.export },
			);
		},
	};
}

function schemaConstructors<
	const Schemas extends Readonly<Record<string, ZodSchema>>,
>(
	schemas: Schemas,
	reference: { readonly module: string; readonly export: string },
) {
	const constructors: Record<string, unknown> = Object.create(null);
	for (const key of Object.keys(schemas)) {
		constructors[key] = Object.freeze({
			kind: "typeConstructor",
			output: {
				codecId: ZOD_CODEC_ID,
				nativeType: ZOD_NATIVE_TYPE,
				typeParams: {
					key,
					module: reference.module,
					export: reference.export,
				},
			},
		});
	}
	return Object.freeze(constructors) as {
		readonly [Key in keyof Schemas & string]: {
			readonly kind: "typeConstructor";
			readonly output: {
				readonly codecId: typeof ZOD_CODEC_ID;
				readonly nativeType: typeof ZOD_NATIVE_TYPE;
				readonly typeParams: {
					readonly key: Key;
					readonly module: string;
					readonly export: string;
				};
			};
		};
	};
}
