import { IQueryContext, isTable } from "../IQueryContext";
import BinaryOperatorNode from "./BinaryOperatorNode";
import IdentifierNode from "./IdentifierNode";
import ValueNode from "./ValueNode";

/**
 * Represents a logical equality operation between two nodes (the `eq` query operator).
 * 
 * This is used in queries which resemble the following:
 * 
 *  PartitionKey eq 'foo'
 * 
 * In this case, the `EqualsNode` would be the root node, with the left and right nodes
 * corresponding to the identifier `PartitionKey` and the constant `foo`, respectively.
 * 
 * NOTE: This operation includes backwards compatibility for the `guid` type hint, since
 *       earlier versions of Azurite stored guid values in their raw string format.
 */
export default class EqualsNode extends BinaryOperatorNode {
  get name(): string {
    return `eq`;
  }

  evaluate(context: IQueryContext): any {
    // Table names keep the case they were created with, but are matched
    // case-insensitively when querying tables, as the Table service does.
    if (
      isTable(context) &&
      !(this.left instanceof ValueNode) &&
      !(this.right instanceof ValueNode) &&
      (this.left instanceof IdentifierNode || this.right instanceof IdentifierNode)
    ) {
      const left = this.left.evaluate(context);
      const right = this.right.evaluate(context);
      if (typeof left === "string" && typeof right === "string") {
        return left.toLowerCase() === right.toLowerCase();
      }
    }

    if (this.left instanceof ValueNode) {
      return this.left.compare(context, this.right) === 0;
    }

    if (this.right instanceof ValueNode) {
      return this.right.compare(context, this.left) === 0;
    }

    return this.left.evaluate(context) === this.right.evaluate(context);
  }
}
