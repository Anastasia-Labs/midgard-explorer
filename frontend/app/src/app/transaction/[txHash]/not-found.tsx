import { UnknownTransaction } from "../../../features/transaction/UnknownTransaction";
import NotFound from "../../not-found";

export default function TransactionNotFound() {
  return <UnknownTransaction invalid={<NotFound />} />;
}
