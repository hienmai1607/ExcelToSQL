"""The notification emails that an Administrator can switch off one by one (docs/email-notifications.md)."""
from typing import NamedTuple


class Event(NamedTuple):
    name: str
    recipients: str


EVENTS = {
    "PackagingRequestCreated": Event("New Packaging Request", "Packaging Managers"),
    "PackagingAssigned": Event("Packaging PIC assigned", "The new PIC"),
    "PackagingSubmitted": Event("Packaging response submitted", "Packaging Managers"),
    "PackagingReturned": Event("Packaging response returned by the manager", "PIC"),
    "PackagingApproved": Event("Packaging response approved by the manager", "Sales person who made the request"),
    "PackagingSalesReturned": Event("Packaging response returned by Sales", "PIC and Packaging Managers"),
    "RecipeRequestCreated": Event("New Recipe Request", "NPD Managers"),
    "RecipeAssigned": Event("Recipe PIC assigned", "The new PIC"),
    "RecipeSubmitted": Event("Recipe Sheet submitted", "NPD Managers"),
    "RecipeReturned": Event("Recipe Sheet returned by the manager", "PIC"),
    "RecipeApproved": Event("Recipe Sheet approved by the manager", "Sales person who made the request"),
    "RecipeSalesReturned": Event("Recipe Sheet returned by Sales", "PIC and NPD Managers"),
    "RecipeCodeSubmitted": Event("Recipe Code submitted", "NPD Managers"),
    "RecipeCodeReviewed": Event("Recipe Code approved or returned", "The person who submitted it"),
    "RequestsOnHold": Event("Request on hold because Sales put the item on hold", "PIC and the managers of that team"),
    "RequestsResumed": Event("Request resumed by Sales", "PIC and the managers of that team"),
    "RequestsCanceled": Event("Request canceled because Sales canceled or abandoned the item", "PIC and the managers of that team"),
}
