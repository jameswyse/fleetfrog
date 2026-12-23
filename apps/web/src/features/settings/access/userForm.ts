import { Option, Schema } from "effect";

import { formText } from "#/ui/formText.ts";
import {
  DisplayName,
  Email,
  maximumPasswordLength,
  minimumPasswordLength,
} from "@fleetfrog/protocol/domain/user";

export const decodeEmail = Schema.decodeUnknownOption(Email);

export const Field = Schema.Literals(["displayName", "email", "password", "confirm"]);
export type Field = typeof Field.Type;

export const FieldError = Schema.Struct({ field: Field, message: Schema.String });
export type FieldError = typeof FieldError.Type;

const problems = {
  displayName: (values: FormData) => {
    const name = formText(values, "displayName").trim();

    if (name === "") {
      return "Enter a name.";
    }

    return Schema.is(DisplayName)(name) ? null : "Use up to 80 characters.";
  },
  email: (values: FormData) =>
    Option.isNone(decodeEmail(formText(values, "email")))
      ? "Enter an email address, such as ada@example.com."
      : null,
  password: (values: FormData, passwordOptional: boolean) => {
    const password = formText(values, "password");

    if (password.length > maximumPasswordLength) {
      return `Use up to ${maximumPasswordLength} characters.`;
    }

    return (passwordOptional && password === "") || password.length >= minimumPasswordLength
      ? null
      : `Use at least ${minimumPasswordLength} characters.`;
  },
  confirm: (values: FormData) =>
    formText(values, "password") === formText(values, "confirm")
      ? null
      : "The passwords don't match.",
} satisfies Record<Field, (values: FormData, passwordOptional: boolean) => string | null>;

export function validateFields(
  values: FormData,
  fields: ReadonlyArray<Field>,
  { passwordOptional }: { readonly passwordOptional: boolean },
) {
  return fields.flatMap((field) => {
    const message = problems[field](values, passwordOptional);

    return message === null ? [] : [{ field, message }];
  });
}

export function checkFields(
  form: HTMLFormElement,
  fields: ReadonlyArray<Field>,
  options: { readonly passwordOptional: boolean } = { passwordOptional: false },
): ReadonlyArray<FieldError> {
  const values = new FormData(form);

  const errors = validateFields(values, fields, options);

  const input = errors[0] === undefined ? null : form.elements.namedItem(errors[0].field);

  if (input instanceof HTMLInputElement) {
    input.focus();
  }

  return errors;
}

export function messageFor<Name extends string>(
  errors: ReadonlyArray<{ readonly field: Name; readonly message: string }>,
  field: NoInfer<Name>,
): string | undefined {
  return errors.find((error) => error.field === field)?.message;
}
