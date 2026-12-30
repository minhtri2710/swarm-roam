import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { GroupIcon, requestForm, thingPage } from "@earendil-works/pi-roam/v1/web";
import { BOARD_READ, Board } from "./board.tsx";
import { PlanCardForm, PlanWords, WaitCardForm, WaitWords } from "./card.tsx";
import { PlanCard, SettingsKind, SwarmBoard, SwarmKind, WaitCard } from "./contract.ts";
import { messages } from "./messages.ts";
import { SETTINGS_READ, SettingsPart } from "./settings.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, SwarmKind, {
		title: messages.message("kindTitle"),
		icon: GroupIcon,
		views: [{ id: SwarmBoard, title: messages.message("view"), area: "main", component: Board, read: BOARD_READ }],
	});
	thingPage(self, SettingsKind, {
		title: messages.message("kindTitle"),
		icon: GroupIcon,
		views: [],
		configuration: true,
		hiddenLine: messages.message("settingsHidden"),
		settings: { component: SettingsPart, read: SETTINGS_READ },
	});
	// Kept while Pi reads the request again, as when another one closes: a card made anew would start its pause again.
	requestForm(self, PlanCard, PlanCardForm, { icon: GroupIcon, description: PlanWords, keepDraft: true });
	requestForm(self, WaitCard, WaitCardForm, { icon: GroupIcon, description: WaitWords });
	self.contribute(Translations, messages.translations);
});
