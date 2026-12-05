[out:json][timeout:60];
(
  node["amenity"="parcel_locker"](51.60,7.69,51.75,8.00);
  way["amenity"="parcel_locker"](51.60,7.69,51.75,8.00);
  node["amenity"="vending_machine"]["vending"="parcel_pickup;parcel_mail_in"](51.60,7.69,51.75,8.00);
  node["amenity"="vending_machine"]["vending"~"parcel"](51.60,7.69,51.75,8.00);
);
out center tags;
