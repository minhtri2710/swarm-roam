import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { GroupIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { BOARD_READ, Board } from "./board.tsx";
import { SwarmBoard, SwarmKind } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	thingPage(self, SwarmKind, {
		title: messages.message("kindTitle"),
		icon: GroupIcon,
		views: [{ id: SwarmBoard, title: messages.message("view"), area: "main", component: Board, read: BOARD_READ }],
	});
	self.contribute(Translations, messages.translations);
});
