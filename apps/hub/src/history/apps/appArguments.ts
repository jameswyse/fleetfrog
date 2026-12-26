import { parse } from "acorn";
import { ancestor } from "acorn-walk";
import { Predicate } from "effect";

import type { AnyNode, CallExpression } from "acorn";

export function literal(node: AnyNode | undefined) {
  if (node?.type === "Literal" && Predicate.isString(node.value)) {
    return node.value;
  }

  return node?.type === "TemplateLiteral" && node.expressions.length === 0
    ? (node.quasis[0]?.value.cooked ?? null)
    : null;
}

export function fields(node: AnyNode | undefined) {
  if (node?.type !== "ObjectExpression") {
    return null;
  }

  const values = new Map<string, AnyNode>();

  for (const property of node.properties) {
    if (property.type !== "Property" || property.computed || property.kind !== "init") {
      return null;
    }

    const key = property.key.type === "Identifier" ? property.key.name : literal(property.key);

    if (key === null || values.has(key)) {
      return null;
    }

    values.set(key, property.value);
  }

  return values;
}

export type AppArguments = NonNullable<ReturnType<typeof fields>>;

function scriptedTool({ callee, arguments: args }: CallExpression) {
  if (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    callee.object.name === "tools"
  ) {
    const name =
      !callee.computed && callee.property.type === "Identifier"
        ? callee.property.name
        : literal(callee.property);

    return { name, argument: args[0] };
  }

  const [load] = callee.type === "CallExpression" ? callee.arguments : [];

  const helper =
    callee.type === "Identifier"
      ? callee.name
      : load?.type === "CallExpression"
        ? literal(load.arguments[0])
        : null;

  return { name: literal(args[0]), argument: args[1], helper };
}

interface ParsedCall {
  readonly name: string;
  readonly args: AppArguments | null;
  readonly helper?: string | null;
  readonly conditional?: boolean;
}

function inFunction(node: AnyNode) {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  );
}

function conditional(parents: readonly AnyNode[]) {
  return parents.some((parent, index) => {
    const child = parents[index + 1];

    if (parent.type === "LogicalExpression") {
      return parent.right === child;
    }

    if (parent.type === "ConditionalExpression" || parent.type === "IfStatement") {
      return parent.test !== child;
    }

    return (
      inFunction(parent) ||
      parent.type === "SwitchCase" ||
      parent.type === "CatchClause" ||
      (parent.type === "TryStatement" && parent.handler !== null && parent.block === child) ||
      parent.type === "ForStatement" ||
      parent.type === "ForInStatement" ||
      parent.type === "ForOfStatement" ||
      parent.type === "WhileStatement"
    );
  });
}

export function appArguments(input: string, direct: string | null): readonly ParsedCall[] {
  const calls: ParsedCall[] = [];

  try {
    const program = parse(direct === null ? input : `(${input}\n)`, {
      ecmaVersion: "latest",
      sourceType: "module",
      allowReturnOutsideFunction: true,
    });

    if (direct !== null) {
      const [statement] = program.body;
      const argument = statement?.type === "ExpressionStatement" ? statement.expression : undefined;

      return [{ name: direct, args: fields(argument) }];
    }

    let mayHaveReturned = false;

    ancestor(program, {
      ReturnStatement(_, __, parents) {
        if (!parents.some(inFunction)) {
          mayHaveReturned = true;
        }
      },
      CallExpression(node, _, parents) {
        const tool = scriptedTool(node);

        if (tool.name !== null && !parents.some((parent) => parent.type === "TemplateLiteral")) {
          calls.push({
            name: tool.name,
            args: fields(tool.argument),
            conditional: mayHaveReturned || conditional(parents),
            ...("helper" in tool && { helper: tool.helper }),
          });
        }
      },
    });
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) {
      return direct === null ? [] : [{ name: direct, args: null }];
    }

    throw error;
  }

  return calls;
}
