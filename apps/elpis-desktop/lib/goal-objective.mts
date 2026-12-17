// Check visibility without stripping joiners or direction marks from a real objective.
export const hasGoalText = (value: string) => /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(value);
