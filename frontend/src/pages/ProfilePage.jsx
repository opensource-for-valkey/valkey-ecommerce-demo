import React from "react";
import PageShell from "./PageShell";
import Profile from "../components/Profile";

const ProfilePage = () => (
  <PageShell title={"My profile"}>
    <Profile />
  </PageShell>
);

export default ProfilePage;
